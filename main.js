require('dotenv').config();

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
    // Try to load service account from file or environment
    const serviceAccountPath = process.env.GOOGLE_APPLICATION_CREDENTIALS;
    console.debug('serviceAccountPath', serviceAccountPath);
    const serviceAccount = require(serviceAccountPath);
    
    admin.initializeApp({
        credential: admin.credential.cert(serviceAccount),
        projectId: serviceAccount.project_id
    });
    firebaseInitialized = true;
    console.log('Firebase Admin initialized with service account');
} catch (err) {
    console.warn('Could not initialize Firebase Admin:', err.message);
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

// Cache App Check token (valid for ~1 hour)
let cachedAppCheckToken = null;
let tokenExpiresAt = 0;

// Generate or reuse App Check token
async function getAppCheckToken() {
    if (!firebaseInitialized) {
        return null;
    }
    
    // Reuse cached token if still valid (with 5 min buffer)
    const now = Date.now();
    if (cachedAppCheckToken && tokenExpiresAt > now + 5 * 60 * 1000) {
        console.log('Using cached App Check token, expires:', new Date(tokenExpiresAt).toISOString());
        return cachedAppCheckToken;
    }
    
    try {
        const appCheckToken = await admin.appCheck().createToken(FIREBASE_APP_ID);
        cachedAppCheckToken = appCheckToken.token;
        tokenExpiresAt = now + appCheckToken.ttlMillis;
        console.log('Generated new App Check token, expires:', new Date(tokenExpiresAt).toISOString());
        return cachedAppCheckToken;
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
        // Default fullPage to false if height is specified, otherwise true
        const heightSpecified = req.query.height !== undefined;
        const fullPage = req.query.fullPage === 'true' ? true : 
                         req.query.fullPage === 'false' ? false : 
                         !heightSpecified;
        const debug = req.query.debug === 'true'; // Return debug info instead of screenshot
        const timeout = parseInt(req.query.timeout) || 30000;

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
        const appCheckToken = await getAppCheckToken();
        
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
            const reason = request.failure()?.errorText || 'unknown';
            
            // Ignore ERR_ABORTED - these are expected when page closes (analytics, long-polling, etc.)
            if (reason === 'net::ERR_ABORTED') {
                return;
            }
            
            const failure = {
                url: request.url(),
                reason
            };
            failedRequests.push(failure);
            console.log('REQUEST FAILED:', failure.url, '-', failure.reason);
        });
        
        // Retry logic for page load and content waiting
        const maxRetries = 3;
        let lastError = null;
        
        for (let attempt = 1; attempt <= maxRetries; attempt++) {
            try {
                if (attempt > 1) {
                    console.log(`Retry attempt ${attempt}/${maxRetries}...`);
                }
                
                await page.goto(decodedUrl, { 
                    waitUntil: 'networkidle2',
                    timeout
                });

                // Wait for custom selector if provided
                if (selector) {
                    const decodedSelector = decodeURIComponent(selector);
                    console.log('Waiting for selector:', decodedSelector);
                    await page.waitForSelector(decodedSelector, { timeout: timeout / maxRetries });
                    console.log('Selector found!');
                }

                // Wait for specific text to appear in the document
                if (waitForText) {
                    const decodedText = decodeURIComponent(waitForText);
                    console.log('Waiting for text:', decodedText);
                    await page.waitForFunction(
                        (text) => document.body.innerText.includes(text),
                        { timeout: timeout / maxRetries },
                        decodedText
                    );
                    console.log('Text found!');
                }
                
                // Success - break out of retry loop
                lastError = null;
                break;
            } catch (err) {
                lastError = err;
                console.log(`Attempt ${attempt} failed:`, err.message);
                
                if (attempt < maxRetries) {
                    // Reload the page for next attempt
                    await page.reload({ waitUntil: 'networkidle2', timeout });
                }
            }
        }
        
        if (lastError) {
            throw lastError;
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
        
        const screenshot = await page.screenshot({ 
            type: 'png',
            fullPage,
            encoding: 'binary'
        });
        
        const buffer = Buffer.from(screenshot);
        console.log('Screenshot size:', buffer.length, 'bytes');
        
        res.writeHead(200, {
            'Content-Type': 'image/png',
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
        console.log('  - debug: Return JSON with console logs and page info instead of screenshot (set to "true")');
    });
});
