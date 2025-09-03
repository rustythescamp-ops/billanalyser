import { initializeApp } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-app.js";
import { getAuth, signInAnonymously, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-auth.js";
import { getFirestore, doc, setDoc, onSnapshot } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-firestore.js";

// Firebase boilerplate setup
const appId = typeof __app_id !== 'undefined' ? __app_id : 'default-app-id';
const firebaseConfig = typeof __firebase_config !== 'undefined' ? JSON.parse(__firebase_config) : {};

let app, db, auth;
let userId = null;
let isAuthReady = false;

// Global data stores
let billData = null;
let smartMeterData = null;
let isBillDataLoaded = false;

const appContent = document.getElementById('app-content');
const loadBillButton = document.getElementById('load-bill-button');
const smartMeterFileUpload = document.getElementById('smart-meter-file-upload');
const statusMessage = document.getElementById('status-message');
const statusText = document.getElementById('status-text');
const loadingSpinner = document.getElementById('loading-spinner');
const extractedDataContainer = document.getElementById('extracted-data-container');
const extractedData = document.getElementById('extracted-data');
const tableContainer = document.getElementById('table-container');
const usageTableBody = document.getElementById('usage-table-body');
const tableNoData = document.getElementById('table-no-data');
const comparisonResultsContainer = document.getElementById('comparison-results-container');
const comparisonResults = document.getElementById('comparison-results');
const modalContainer = document.getElementById('modal-container');
const modalContent = document.getElementById('modal-content');
const aiAnalysisContainer = document.getElementById('ai-analysis-container');
const aiAnalysisContent = document.getElementById('ai-analysis-content');
const aiButtonContainer = document.getElementById('ai-button-container');
const analyzeButton = document.getElementById('analyze-button');

// This is a mock representation of the bill content, simulating the text extraction from a PDF.
const billContent = `
    --- PAGE 1 ---
    Energy Australia
    Tax invoice
    EnergyAustralia Pty Ltd ABN 99 086 014 968
    MRS Julie Anne Unsworth
    PO BOX 160
    MOSMAN NSW 2088
    
    Your electricity account
    "Account number:","1314344083"
    "National Metering Identifier (NMI):","41032039322"
    "Service address:","19 Plunkett RD", "MOSMAN, NSW 2088"
    "Bill issue date:","16 Jul 2025"
    
    Your bill
    Amount due $438.36
    Direct debit due date 04 Aug 2025

    --- PAGE 2 ---
    
    "Tariff", "Meter number", "Bill days", "Current reading", "Previous reading", "Total usage"
    "Balance Plan (Home) Peak", "619003", "91", "1704", "858", "846.00 KWH"
    "Balance Plan (Home) Peak", "619004", "91", "16100", "16014", "86.00 KWH"
    "Balance Plan (Home) Controlled Load", "616895", "91", "92721", "92721", "0.00 KWH"
`;

// Mock pricing data for comparison (rates per kWh and daily supply charges)
const mockPlans = [
    {
        name: "Current Plan (Energy Australia)",
        rates: {
            "Balance Plan (Home) Peak": 0.32,
            "Balance Plan (Home) Controlled Load": 0.25,
        },
        supplyCharge: 1.10, // per day
        discounts: 0
    },
    {
        name: "Flexi Plan (Competitor)",
        rates: {
            "Flexi Plan (Home) Peak": 0.29,
            "Flexi Plan (Home) Controlled Load": 0.22,
        },
        supplyCharge: 0.95, // per day
        discounts: 0
    },
    {
        name: "Green Power (Competitor)",
        rates: {
            "Green Power (Home) Peak": 0.35,
            "Green Power (Home) Controlled Load": 0.28,
        },
        supplyCharge: 1.20, // per day
        discounts: 0
    },
    {
        name: "Seniors Plan (New Provider)",
        rates: {
            "Seniors Plan (Home) Peak": 0.31,
            "Seniors Plan (Home) Controlled Load": 0.24,
        },
        supplyCharge: 1.05, // per day
        discounts: 0.15
    }
];

// Function to show a modal with a message
function showModal(message, isError = false) {
    modalContent.innerHTML = `
        <div class="p-4 ${isError ? 'bg-red-100' : 'bg-gray-100'} rounded-lg">
            <p class="${isError ? 'text-red-700' : 'text-gray-700'} font-medium text-center">${message}</p>
        </div>
    `;
    modalContainer.classList.remove('hidden');
}

// Function to hide the modal
function hideModal() {
    modalContainer.classList.add('hidden');
}

// Close modal when clicking outside
modalContainer.addEventListener('click', (e) => {
    if (e.target === modalContainer) {
        hideModal();
    }
});

// Initialize Firebase
function initFirebase() {
    try {
        if (Object.keys(firebaseConfig).length > 0) {
            app = initializeApp(firebaseConfig);
            db = getFirestore(app);
            auth = getAuth(app);
            return true;
        } else {
            console.error("Firebase not initialized.");
            return false;
        }
    } catch (e) {
        console.error("Firebase initialization failed:", e);
        return false;
    }
}

// Handle anonymous authentication on page load
function handleAuth() {
    if (!initFirebase()) return;
    signInAnonymously(auth)
        .then((userCredential) => {
            userId = userCredential.user.uid;
            isAuthReady = true;
            document.getElementById('user-id').textContent = userId;
            document.getElementById('user-id-container').classList.remove('hidden');
            appContent.classList.remove('hidden');
            console.log("Signed in anonymously.", userId);
            loadSmartMeterDataFromFirestore();
        })
        .catch((error) => {
            console.error("Anonymous sign-in failed:", error);
            showModal("Failed to sign in. Please try again later.", true);
        });
}

// Initial setup
handleAuth();

// Event listener for bill file upload (PDF)
loadBillButton.addEventListener('click', async (event) => {
    showLoading('Analyzing bill...');

    // Reset UI
    extractedDataContainer.classList.add('hidden');
    comparisonResultsContainer.classList.add('hidden');
    aiAnalysisContainer.classList.add('hidden');
    extractedData.innerHTML = '';
    comparisonResults.innerHTML = '';

    try {
        const apiUrl = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-preview-05-20:generateContent?key=';
        const systemPrompt = "You are a financial analyst. Your task is to extract key data points from an energy bill. Extract the following from the provided text and return the result as a JSON object: 'Account number', 'National Metering Identifier (NMI)', 'Service address', 'Bill issue date', 'Amount due', 'Direct debit due date', and 'Tariff' and 'Total usage' for each line item. Group the tariff and usage into an array of objects called 'usage_details'. Ensure all values are strings or numbers as appropriate.";

        const payload = {
            contents: [{ parts: [{ text: `Here is the bill text: \n${billContent}` }] }],
            generationConfig: {
                responseMimeType: "application/json"
            },
            systemInstruction: {
                parts: [{ text: systemPrompt }]
            }
        };

        const response = await fetch(apiUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });

        if (!response.ok) {
            throw new Error(`API response was not ok: ${response.statusText}`);
        }

        const result = await response.json();
        const jsonText = result.candidates[0].content.parts[0].text;
        billData = JSON.parse(jsonText);
        isBillDataLoaded = true;

        hideLoading('Bill analysis complete!');

        displayExtractedData(billData);
        runComparison(billData);
        checkDataAndShowAIButton();

    } catch (error) {
        console.error('Error analyzing bill:', error);
        hideLoading('Error analyzing bill. Please try again.', true);
        showModal('There was an error processing the bill. Please check the console for details.', true);
    }
});

// Event listener for smart meter file upload (CSV)
smartMeterFileUpload.addEventListener('change', async (event) => {
    const file = event.target.files[0];
    if (!file) return;

    showLoading('Processing smart meter data...');

    const reader = new FileReader();
    reader.onload = async (e) => {
        const text = e.target.result;
        try {
            smartMeterData = parseCSV(text);
            if (isAuthReady) {
              await saveToFirestore(smartMeterData);
            }

            const validEntriesCount = smartMeterData.length;
            const totalLines = text.trim().split('\n').length - 1;

            hideLoading(`Successfully processed ${validEntriesCount} out of ${totalLines} data points.`);

            if (validEntriesCount > 0) {
                displayDataInTable(smartMeterData);
            } else {
                tableContainer.classList.remove('hidden');
                tableNoData.classList.remove('hidden');
            }
            checkDataAndShowAIButton();
        } catch (error) {
            console.error("Error processing CSV file:", error);
            hideLoading('Error processing CSV file.', true);
            showModal('There was an error processing the CSV file. Please ensure it is in the correct format.', true);
        }
    };
    reader.readAsText(file);
});

// Event listener for AI Analysis button
analyzeButton.addEventListener('click', async () => {
    if (!billData || !smartMeterData) {
        showModal("Please upload both a bill and smart meter data before analyzing.", true);
        return;
    }

    showLoading("Analyzing with AI...");

    aiAnalysisContainer.classList.add('hidden');
    aiAnalysisContent.textContent = '';

    try {
        const apiUrl = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-preview-05-20:generateContent?key=';
        const prompt = `
            You are a data analyst. Analyze the following energy bill and smart meter usage data.
            
            Bill Data:
            ${JSON.stringify(billData, null, 2)}

            Smart Meter Daily Usage Data:
            ${JSON.stringify(smartMeterData, null, 2)}

            Provide a summary of the user's energy usage patterns. Explain any noticeable trends, such as peaks and troughs in consumption. Give actionable advice on how they could reduce their energy use based on their specific patterns.
        `;

        const payload = {
            contents: [{ parts: [{ text: prompt }] }],
            tools: [{ "google_search": {} }],
            systemInstruction: {
                parts: [{ text: "Provide a concise, single-paragraph summary of the key findings in a friendly and helpful tone." }]
            },
        };

        const response = await fetch(apiUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });

        if (!response.ok) {
            throw new Error(`API response was not ok: ${response.statusText}`);
        }

        const result = await response.json();
        const analysisText = result.candidates[0].content.parts[0].text;

        hideLoading('Analysis complete!');
        aiAnalysisContainer.classList.remove('hidden');
        aiAnalysisContent.textContent = analysisText;

    } catch (error) {
        console.error("Error with AI analysis:", error);
        hideLoading("Failed to perform AI analysis.", true);
        showModal("There was an error with the AI analysis. Please try again later.", true);
    }
});

function showLoading(message) {
    statusMessage.classList.remove('hidden', 'bg-green-100', 'text-green-700', 'bg-red-100', 'text-red-700');
    statusMessage.classList.add('bg-gray-100', 'text-gray-700');
    loadingSpinner.classList.remove('hidden');
    statusText.textContent = message;
}

function hideLoading(message, isError = false) {
    loadingSpinner.classList.add('hidden');
    statusText.textContent = message;
    statusMessage.classList.remove('bg-gray-100', 'text-gray-700');
    if (isError) {
        statusMessage.classList.add('bg-red-100', 'text-red-700');
    } else {
        statusMessage.classList.add('bg-green-100', 'text-green-700');
    }
    setTimeout(() => {
        // Clear message after a short delay
        statusMessage.classList.add('hidden');
    }, 5000);
}

// Function to parse the CSV file
function parseCSV(csvText) {
    const lines = csvText.trim().split('\n');
    if (lines.length < 2) {
        return [];
    }
    const headers = lines[0].split(',').map(h => h.trim().replace(/"/g, ''));
    const data = [];
    for (let i = 1; i < lines.length; i++) {
        const line = lines[i].trim();
        if (!line) continue; // Skip empty lines

        const values = line.split(',');
        if (values.length !== headers.length) {
            console.warn('Skipping malformed line:', line);
            continue; // Skip lines that don't match the header count
        }

        try {
            const entry = {};
            headers.forEach((header, index) => {
                entry[header] = values[index].trim().replace(/"/g, '');
            });

            let consumptionValue = parseFloat(entry['CONSUMPTION(KWH)']);
            if (isNaN(consumptionValue)) {
                consumptionValue = 0;
            }

            const dateString = entry['READ DATE'];
            const date = parseDate(dateString);

            if (!isNaN(date.getTime())) {
                data.push({
                    date: date,
                    consumption: consumptionValue
                });
            }
        } catch (e) {
            console.error(`Error parsing line ${i + 1}:`, line, e);
            // Continue to next line instead of throwing
        }
    }
    return data;
}

// Custom function to parse date strings like "DD MMMM YYYY"
function parseDate(dateStr) {
    const parts = dateStr.split(' ');
    const day = parseInt(parts[0], 10);
    const month = {
        'January': 0, 'February': 1, 'March': 2, 'April': 3, 'May': 4, 'June': 5,
        'July': 6, 'August': 7, 'September': 8, 'October': 9, 'November': 10, 'December': 11
    }[parts[1]];
    const year = parseInt(parts[2], 10);
    return new Date(year, month, day);
}

// Function to save data to Firestore
async function saveToFirestore(data) {
    if (!db || !userId) {
        console.error("Firebase not initialized or user not authenticated.");
        return;
    }
    const smartMeterDataPath = `/artifacts/${appId}/users/${userId}/smartMeterData`;
    const docRef = doc(db, smartMeterDataPath, 'usage');
    const dataString = JSON.stringify(data);
    await setDoc(docRef, { data: dataString });
    console.log("Data saved to Firestore.");
}

// Function to load data from Firestore
async function loadSmartMeterDataFromFirestore() {
    if (!db || !userId) {
        console.error("Firebase not initialized or user not authenticated.");
        return;
    }
    const smartMeterDataPath = `/artifacts/${appId}/users/${userId}/smartMeterData`;
    const docRef = doc(db, smartMeterDataPath, 'usage');
    onSnapshot(docRef, (docSnap) => {
        if (docSnap.exists()) {
            try {
                const data = JSON.parse(docSnap.data().data);
                smartMeterData = data.map(d => ({
                    date: new Date(d.date),
                    consumption: d.consumption
                }));
                displayDataInTable(smartMeterData);
                console.log("Data loaded from Firestore.");
                checkDataAndShowAIButton();
            } catch (e) {
                console.error("Error parsing data from Firestore:", e);
            }
        } else {
            console.log("No smart meter data found for this user.");
        }
    }, (error) => {
        console.error("Error listening to Firestore:", error);
    });
}

// Function to display data in a table
function displayDataInTable(data) {
    tableContainer.classList.remove('hidden');
    usageTableBody.innerHTML = '';
    tableNoData.classList.add('hidden');

    if (data.length === 0) {
        tableNoData.classList.remove('hidden');
        return;
    }

    data.forEach(d => {
        const row = document.createElement('tr');
        row.classList.add('hover:bg-gray-50');

        const dateCell = document.createElement('td');
        dateCell.classList.add('px-6', 'py-4', 'whitespace-nowrap', 'text-sm', 'font-medium', 'text-gray-900');
        dateCell.textContent = d.date.toLocaleDateString('en-AU', { day: '2-digit', month: 'short', year: 'numeric' });

        const consumptionCell = document.createElement('td');
        consumptionCell.classList.add('px-6', 'py-4', 'whitespace-nowrap', 'text-sm', 'text-gray-500', 'text-right');
        consumptionCell.textContent = d.consumption.toFixed(2);

        row.appendChild(dateCell);
        row.appendChild(consumptionCell);
        usageTableBody.appendChild(row);
    });
}

// Function to display extracted data
function displayExtractedData(data) {
    extractedDataContainer.classList.remove('hidden');
    let html = '';
    for (const key in data) {
        if (key !== 'usage_details') {
            html += `
                <div class="bg-white rounded-lg shadow-sm p-4">
                    <p class="text-xs font-semibold text-gray-400 uppercase">${key.replace(/_/g, ' ')}</p>
                    <p class="text-lg font-medium text-gray-700">${data[key]}</p>
                </div>
            `;
        }
    }
    if (data.usage_details && data.usage_details.length > 0) {
         html += `
            <div class="col-span-1 md:col-span-2 bg-white rounded-lg shadow-sm p-4">
                <p class="text-xs font-semibold text-gray-400 uppercase mb-2">Usage Breakdown</p>
                ${data.usage_details.map(item => `
                    <div class="flex justify-between items-center py-1">
                        <span class="text-sm font-medium text-gray-600">${item.Tariff}</span>
                        <span class="text-sm font-medium text-gray-800">${parseFloat(item['Total usage'])} kWh</span>
                    </div>
                `).join('')}
            </div>
        `;
    }
    extractedData.innerHTML = html;
}

// Function to run the comparison
function runComparison(billData) {
    comparisonResultsContainer.classList.remove('hidden');
    let resultsHtml = '';
    const billDays = 91; // Hardcoded from the bill content for this example

    // Calculate current bill cost
    let totalCurrentCost = 0;
    const currentPlan = mockPlans[0];
    billData.usage_details.forEach(item => {
        const tariffName = item.Tariff;
        const usage = parseFloat(item['Total usage']);
        const rate = currentPlan.rates[tariffName];
        if (rate) {
            totalCurrentCost += usage * rate;
        }
    });
    totalCurrentCost += currentPlan.supplyCharge * billDays;

    // Generate results for each plan
    mockPlans.forEach(plan => {
        let planCost = 0;
        let usageTotal = 0;
        billData.usage_details.forEach(item => {
            const tariffName = item.Tariff;
            const usage = parseFloat(item['Total usage']);
            usageTotal += usage;
            // Find the rate for the corresponding tariff in the new plan
            const rate = plan.rates[Object.keys(plan.rates).find(key => key.includes(tariffName.split(' ')[0]))];
            if (rate) {
                planCost += usage * rate;
            }
        });
        planCost += plan.supplyCharge * billDays;
        planCost = planCost * (1 - plan.discounts);
        const savings = totalCurrentCost - planCost;

        resultsHtml += `
            <div class="bg-white rounded-xl p-4 shadow-md flex justify-between items-center transition-transform transform hover:scale-105">
                <div>
                    <p class="text-lg font-semibold text-gray-800">${plan.name}</p>
                    <p class="text-sm text-gray-500">Estimated quarterly cost: <span class="font-bold text-gray-700">$${planCost.toFixed(2)}</span></p>
                </div>
                <div class="text-right">
                    ${savings > 0 ?
                        `<p class="text-lg font-bold text-green-600">You could save</p><p class="text-xl font-bold text-green-600">$${savings.toFixed(2)}</p>` :
                        `<p class="text-lg font-bold text-red-600">Estimated cost</p><p class="text-xl font-bold text-red-600">$${Math.abs(savings).toFixed(2)}</p>`
                    }
                </div>
            </div>
        `;
    });

    comparisonResults.innerHTML = resultsHtml;
}

// Function to check if both datasets are loaded and show the AI button
function checkDataAndShowAIButton() {
    if (isBillDataLoaded && smartMeterData) {
        aiButtonContainer.classList.remove('hidden');
    } else {
        aiButtonContainer.classList.add('hidden');
    }
}
