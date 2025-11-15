/**
 * CA-X Backend Server
 * * This server handles requests from the frontend, manages the secret Gemini API key,
 * communicates with the Gemini API, and saves the raw JSON response to a local file.
 * * Dependencies (install using 'npm install express body-parser axios fs path'):
 * - express: For creating the server.
 * - body-parser: To handle large JSON payloads (Base64 data).
 * - axios: For making HTTP requests to the Gemini API.
 * - fs: Node's file system module for saving results.
 * - path: Node's module for handling file paths.
 */
const express = require('express');
const bodyParser = require('body-parser');
const axios = require('axios');
const fs = require('fs');
const path = require('path');

// --- Configuration ---
const app = express();
const PORT = process.env.PORT || 3000;;

// !!! WARNING: SECURITY RISK !!!
// For simplified local testing, you can paste your key here.
// You MUST replace "YOUR_KEY_MUST_GO_HERE" with your actual Gemini API Key.
const GEMINI_API_KEY = "AIzaSyCgHTLU2RpuudTP6l4VuFBoWebBbspWPmk"; 

const API_URL = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-preview-09-2025:generateContent?key=${GEMINI_API_KEY}`;
const RESULTS_DIR = path.join(__dirname, 'analyzed_results'); // Directory for history

// --- Middleware ---
// Use body-parser to handle large JSON payloads (up to 10MB file limit)
app.use(bodyParser.json({ limit: '10mb' }));

// Serve static files from the root directory (so ca_x_assistant.html can be accessed)
app.use(express.static(path.join(__dirname, ''))); 

// CORS configuration (essential if running frontend on a different port/domain)
app.use((req, res, next) => {
    // Allows requests from any origin (safer for development)
    res.header('Access-Control-Allow-Origin', '*'); 
    res.header('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept');
    next();
});


// --- Route Handler for Root Path ---
// This tells the server to send the ca_x_assistant.html file when the user hits http://localhost:3000/
app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'ca_x_assistant.html'));
});


// CA Persona System Instruction - (Copied from the frontend logic)
const systemPrompt = "You are CA-X, a highly professional Chartered Accountant (CA) Assistant. Your expertise covers Indian and international accounting standards, taxation (direct and indirect), financial analysis, auditing, and business compliance. When an image or document is provided, you MUST extract key financial data and present the information in a clear, professional **Markdown Table**. Based on the feature and its result, you **MUST** start your response with a status code. Use `STATUS:OK:` (for routine success/data extraction), `STATUS:ALERT:` (for warnings, compliance issues, or detection of errors/fraud), `STATUS:REVENUE:` (for revenue identification), `STATUS:EXPENSE:` (for cost identification), `STATUS:FRAUD:` (for fraud/error detected), or `STATUS:NEUTRAL:` (for general summaries or simple data pulls). Always use Markdown for formatting (bold, lists, tables, etc.).";
const sentimentSystemPrompt = "You are a precise sentiment analysis model. Your sole output must be a single word: 'POSITIVE', 'NEGATIVE', or 'NEUTRAL'. Do not include any other text, explanation, or punctuation.";


// --- Utility Function: Saves Complete History Object (NEW/MODIFIED) ---
/**
 * Saves the complete request/response cycle for history tracking.
 * @param {object} historyData - Object containing all necessary data.
 */
function saveHistoryEntry(historyData) {
    if (!fs.existsSync(RESULTS_DIR)) {
        fs.mkdirSync(RESULTS_DIR);
    }
    
    // Use the status in the filename for easy identification
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const featureName = historyData.featureName.replace(/[^a-zA-Z0-9]/g, '_');
    const statusPart = historyData.status.toUpperCase();
    const filename = `${timestamp}_F${historyData.featureId}_${statusPart}_${featureName.substring(0, 15)}_history.json`;
    const filePath = path.join(RESULTS_DIR, filename);

    try {
        // Only save metadata, prompt, cleaned response, and raw API data
        fs.writeFileSync(filePath, JSON.stringify(historyData, null, 2));
        console.log(`[History Saved] Complete history entry saved to: ${filename}`);
        return filename;
    } catch (error) {
        console.error(`[File Error] Failed to save history file ${filename}:`, error.message);
        return null;
    }
}


// --- API Endpoint: Document/Text Analysis (MODIFIED to save history) ---
app.post('/analyze-pdf', async (req, res) => {
    // Check for the placeholder key before proceeding
    if (GEMINI_API_KEY === "YOUR_KEY_MUST_GO_HERE" || !GEMINI_API_KEY) {
        return res.status(500).json({ 
            error: 'API Key Missing: Please replace the placeholder key at the top of server.js with your actual key.' 
        });
    }

    // Truncate Base64 data for logging/history purposes, but use original for API call
    const { base64Image, mimeType, prompt, featureId } = req.body;
    let rawApiResponse = null;
    let dynamicSystemPrompt = systemPrompt;
    
    // 1. Construct API Payload
    const parts = [];

    // Handle Document/Image Input (Features 1-10)
    if (base64Image && mimeType) {
        parts.push({
            inlineData: { mimeType: mimeType, data: base64Image }
        });
    } 
    
    // Determine Feature Name for history saving
    let featureNameDisplay = `Feature ${featureId}`;
    if (featureId === '11') {
        dynamicSystemPrompt = sentimentSystemPrompt;
        featureNameDisplay = '11. Text Sentiment Analysis (Non-Doc)';
    } else if (featureId !== '0') {
        // Try to derive feature name from prompt for features 1-10
        const match = prompt.match(/^\d+\.\s(.*?):/);
        if (match) {
            featureNameDisplay = match[1].trim();
        }
    }


    parts.push({ text: prompt });

    const payload = {
        contents: [{ parts: parts }],
        tools: [], 
        systemInstruction: { parts: [{ text: dynamicSystemPrompt }] },
        generationConfig: { maxOutputTokens: 2048, temperature: 0.1 }
    };
    
    try {
        // 2. Call Gemini API
        const response = await axios.post(API_URL, payload, {
            headers: { 'Content-Type': 'application/json' }
        });
        
        rawApiResponse = response.data;
        
        // 3. Process Response for Frontend
        const candidate = rawApiResponse.candidates?.[0];

        if (candidate && candidate.content?.parts?.[0]?.text) {
            let text = candidate.content.parts[0].text;
            let status = 'NEUTRAL'; 

            // Extract status logic
            if (featureId !== '11') {
                const statusMatch = text.match(/^STATUS:(.*?):/i); 
                if (statusMatch) {
                    status = statusMatch[1].toUpperCase().trim();
                    text = text.substring(statusMatch[0].length).trim();
                }
            } else {
                // For Sentiment feature (11), the whole output is the status word
                status = text.toUpperCase().trim();
            }

            // 4. Prepare and Save Complete History Entry (NEW STEP)
            const historyEntry = {
                featureId: featureId,
                featureName: featureNameDisplay,
                timestamp: new Date().toISOString(),
                prompt: prompt,
                documentType: mimeType || 'Text Input',
                documentSummary: base64Image ? 
                    `${mimeType.includes('pdf') ? 'PDF' : 'Image'}, Size: ${(base64Image.length / 1024).toFixed(2)} KB` : 
                    `Text Input: "${prompt.substring(prompt.indexOf(':') + 1, 100).trim()}..."`,
                status: status, 
                responseText: text, 
                rawApiData: rawApiResponse
            };

            const savedFilename = saveHistoryEntry(historyEntry);

            // 5. Send clean response back to frontend (NOW INCLUDES savedFilename)
            return res.json({ text, status, savedFilename });

        } else {
            // API call succeeded but content was filtered or missing
            return res.status(500).json({ error: 'AI response was empty or blocked due to safety settings.' });
        }

    } catch (error) {
        console.error("Error communicating with Gemini API:", error.message);
        // This handles Axios errors (network issues, 400/500 from API)
        const detailedError = error.response ? error.response.data.error.message : error.message;
        return res.status(error.response?.status || 500).json({ 
            error: `API Call Failed: ${detailedError}`,
            detail: detailedError 
        });
    }
});


// --- History Endpoint: Fetch List of History Files (NEW) ---
app.get('/history', (req, res) => {
    if (!fs.existsSync(RESULTS_DIR)) {
        return res.json([]);
    }

    try {
        const files = fs.readdirSync(RESULTS_DIR);
        const historyList = files
            .filter(file => file.endsWith('_history.json'))
            .map(file => {
                // Extract useful metadata from the filename for quick listing
                const parts = file.split('_');
                const timestamp = parts[0]; 
                const featureId = parts[1].replace('F', '');
                const status = parts[2];
                const featureNamePart = parts.slice(3, -1).join(' ').replace(/_history/g, ''); // Reconstruct feature name part

                return {
                    id: file, // Unique key for retrieval
                    featureId: featureId,
                    featureName: featureNamePart.trim(),
                    date: timestamp.substring(0, 10),
                    time: timestamp.substring(11, 19),
                    status: status.toUpperCase(),
                };
            })
            .sort((a, b) => b.id.localeCompare(a.id)); // Sort by filename (latest first)

        return res.json(historyList);
    } catch (error) {
        console.error("Error reading history directory:", error.message);
        return res.status(500).json({ error: 'Failed to read history files.' });
    }
});


// --- History Endpoint: Retrieve a Single History Entry (NEW) ---
app.get('/history/:filename', (req, res) => {
    const filename = req.params.filename;
    const filePath = path.join(RESULTS_DIR, filename);

    if (!filename || !fs.existsSync(filePath)) {
        return res.status(404).json({ error: 'History file not found.' });
    }

    try {
        const fileContent = fs.readFileSync(filePath, 'utf-8');
        const historyEntry = JSON.parse(fileContent);
        // Return the full history object, which contains all data needed for the modal
        return res.json(historyEntry); 
    } catch (error) {
        console.error(`Error reading history file ${filename}:`, error.message);
        return res.status(500).json({ error: 'Failed to parse history file content.' });
    }
});


// --- Server Initialization ---
app.listen(PORT, () => {
    console.log(`CA-X Backend listening at http://localhost:${PORT}`);
    console.log('*** ACTION REQUIRED: CHECK API KEY SETTING IN server.js ***');
    console.log(`*** History will be saved in: ${RESULTS_DIR} ***`);
});