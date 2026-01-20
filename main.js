const express = require('express');
const puppeteer = require('puppeteer');
const admin = require('firebase-admin');

const app = express();
const PORT = 3001;

// Firebase App ID (from your Firebase config)
const FIREBASE_APP_ID = process.env.FIREBASE_APP_ID;
console.debug('FIREBASE_APP_ID', FIREBASE_APP_ID);

// Initialize Firebase Admin
let firebaseInitialized = false;
try {
    // Try to load service account from environment variable or fallback to local file
    let serviceAccountPath = process.env.GOOGLE_APPLICATION_CREDENTIALS;
    const fs = require('fs');
    const path = require('path');
    
    // Fallback to local service account file if env var is not set
    if (!serviceAccountPath) {
        serviceAccountPath = path.join(__dirname, 'serviceAccountKey.json');
        console.log('GOOGLE_APPLICATION_CREDENTIALS not set, using fallback:', serviceAccountPath);
    } else {
        console.log('Using service account from GOOGLE_APPLICATION_CREDENTIALS:', serviceAccountPath);
    }
    
    // Check if file exists
    if (!fs.existsSync(serviceAccountPath)) {
        throw new Error(`Service account file not found at: ${serviceAccountPath}`);
    }
    
    const serviceAccount = require(serviceAccountPath);
    
    admin.initializeApp({
        credential: admin.credential.cert(serviceAccount),
        projectId: serviceAccount.project_id
    });
    firebaseInitialized = true;
    console.log('Firebase Admin initialized with service account');
} catch (err) {
    console.warn('Could not initialize Firebase Admin:', err.message);
    console.warn('Stack:', err.stack);
    console.warn('App Check token generation will be disabled');
}

// Realistic user agent to avoid headless detection
const USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

// Launch browser once and reuse
let browser;

async function initBrowser() {
    browser = await puppeteer.launch({
        headless: 'new', // Use new headless mode (less detectable)
        args: [
            '--no-sandbox',
            '--disable-setuid-sandbox',
            '--disable-blink-features=AutomationControlled', // Hide automation
            '--disable-web-security', // Allow cross-origin requests
        ]
    });
    console.log('Browser launched');
}

// Generate App Check token using Firebase Admin SDK
async function generateAppCheckToken() {
    if (!firebaseInitialized) {
        return null;
    }
    
    try {
        const appCheckToken = await admin.appCheck().createToken(FIREBASE_APP_ID);
        console.log('Generated App Check token, expires:', new Date(appCheckToken.ttlMillis + Date.now()).toISOString());
        return appCheckToken.token;
    } catch (err) {
        console.error('Failed to generate App Check token:', err.message);
        return null;
    }
}

app.get('/screenshot', async (req, res) => {
    let context;
    let page;
    
    try {
        const url = req.query.url;
        const selector = req.query.selector;
        const waitForText = req.query.waitForText;
        const width = parseInt(req.query.width) || 1280;
        const height = parseInt(req.query.height) || 720;
        const delay = parseInt(req.query.delay) || 0;
        const fullPage = req.query.fullPage !== 'false'; // defaults to true
        const debug = req.query.debug === 'true'; // Return debug info instead ofscreenshot
        const timeout = parseInt(req.query.timeout) || 30000;
        const format = req.query.format || 'png'; // 'png', 'jpeg', or 'webp'
        const quality = req.query.quality ? parseInt(req.query.quality) : undefined; // 0-100 for jpeg/webp

        if (!url) {
            return res.status(400).json({ error: 'URL parameter is required' });
        }

        // Decode the URL in case it was encoded
        const decodedUrl = decodeURIComponent(url);
        console.log('Taking screenshot of:', decodedUrl);
        console.log('Options:', { width, height, delay, fullPage, debug, timeout });
        
        // Use incognito context for clean state (no cookies/cache)
        context = await browser.createBrowserContext();
        page = await context.newPage();
        
        // Set realistic user agent
        await page.setUserAgent(USER_AGENT);
        
        // Hide webdriver property
        await page.evaluateOnNewDocument(() => {
            Object.defineProperty(navigator, 'webdriver', { get: () => false });
        });
        
        // Generate App Check token before page loads
        const appCheckToken = await generateAppCheckToken();
        
        if (appCheckToken) {
            // Enable request interception to add App Check header to all requests
            await page.setRequestInterception(true);
            
            page.on('request', (request) => {
                const headers = {
                    ...request.headers(),
                    'X-Firebase-AppCheck': appCheckToken,
                };
                request.continue({ headers });
                if (debug) console.log('Request with App Check:', request.url().substring(0, 100));
            });
            
            console.log('App Check token will be added to all requests via X-Firebase-AppCheck header');
        }
        
        await page.setViewport({ width, height });
        
        // Collect console logs and network errors for debugging
        const consoleLogs = [];
        const networkErrors = [];
        const failedRequests = [];
        
        page.on('console', msg => {
            consoleLogs.push({ type: msg.type(), text: msg.text() });
            if (debug) console.log('PAGE LOG:', msg.type(), msg.text());
        });
        
        page.on('pageerror', err => {
            consoleLogs.push({ type: 'error', text: err.message });
            if (debug) console.log('PAGE ERROR:', err.message);
        });
        
        page.on('requestfailed', request => {
            const failure = {
                url: request.url(),
                reason: request.failure()?.errorText || 'unknown'
            };
            failedRequests.push(failure);
            console.log('REQUEST FAILED:', failure.url, '-', failure.reason);
        });
        
        await page.goto(decodedUrl, { 
            waitUntil: 'networkidle2',
            timeout
        });

        // Wait for custom selector if provided
        if (selector) {
            const decodedSelector = decodeURIComponent(selector);
            console.log('Waiting for selector:', decodedSelector);
            await page.waitForSelector(decodedSelector, { timeout });
            console.log('Selector found!');
        }

        // Wait for specific text to appear in the document
        if (waitForText) {
            const decodedText = decodeURIComponent(waitForText);
            console.log('Waiting for text:', decodedText);
            await page.waitForFunction(
                (text) => document.body.innerText.includes(text),
                { timeout },
                decodedText
            );
            console.log('Text found!');
        }

        // Apply custom delay if specified
        if (delay > 0) {
            console.log(`Waiting ${delay}ms before screenshot...`);
            await new Promise(resolve => setTimeout(resolve, delay));
        }
        
        // Debug mode: return page info instead of screenshot
        if (debug) {
            const pageContent = await page.content();
            const bodyText = await page.evaluate(() => document.body.innerText);
            return res.json({
                url: decodedUrl,
                consoleLogs,
                failedRequests,
                pageTitle: await page.title(),
                bodyTextLength: bodyText.length,
                bodyTextPreview: bodyText.substring(0, 2000),
                htmlLength: pageContent.length
            });
        }
        
        const screenshotOptions = { 
            type: format === 'jpg' ? 'jpeg' : format, // normalize 'jpg' to 'jpeg'
            fullPage,
            encoding: 'binary'
        };
        
        // Add quality option for jpeg/webp formats
        if ((format === 'jpeg' || format === 'jpg' || format === 'webp') && quality !== undefined) {
            screenshotOptions.quality = Math.max(0, Math.min(100, quality));
        }
        
        const screenshot = await page.screenshot(screenshotOptions);
        
        const buffer = Buffer.from(screenshot);
        console.log('Screenshot size:', buffer.length, 'bytes');
        
        const contentType = format === 'jpg' || format === 'jpeg' ? 'image/jpeg' : 
                           format === 'webp' ? 'image/webp' : 'image/png';
        
        res.writeHead(200, {
            'Content-Type': contentType,
            'Content-Length': buffer.length
        });
        res.end(buffer);
    } catch (error) {
        console.error('Screenshot error:', error);
        res.status(500).json({ error: error.message });
    } finally {
        // Clean up
        if (page) await page.close();
        if (context) await context.close();
    }
});

// Health check endpoint
app.get('/', (req, res) => {
    res.json({ status: 'ok', message: 'Puppeteer screenshot server running' });
});

// Graceful shutdown
process.on('SIGINT', async () => {
    console.log('Shutting down...');
    if (browser) await browser.close();
    process.exit(0);
});

// Start server
initBrowser().then(() => {
    app.listen(PORT, '0.0.0.0', () => {
        console.log(`Server running at http://localhost:${PORT}`);
        console.log(`Screenshot endpoint: http://localhost:${PORT}/screenshot?url=https://example.com`);
        console.log('Available parameters:');
        console.log('  - url (required): The URL to screenshot');
        console.log('  - selector: CSS selector to wait for before taking screenshot');
        console.log('  - waitForText: Text to wait for before taking screenshot');
        console.log('  - width: Viewport width (default: 1280)');
        console.log('  - height: Viewport height (default: 720)');
        console.log('  - delay: Delay in ms before taking screenshot (default: 0)');
        console.log('  - fullPage: Capture full page (default: true, set to "false" to disable)');
        console.log('  - timeout: Custom timeout in ms (default: 30000)');
        console.log('  - format: Image format - "png", "jpeg"/"jpg", or "webp" (default: "png")');
        console.log('  - quality: Image quality 0-100 for jpeg/webp (optional)');
        console.log('  - debug: Return JSON with console logs and page info instead of screenshot (set to "true")');
    });
});
