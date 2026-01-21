const express = require('express');
const puppeteer = require('puppeteer-extra');
const StealthPlugin = require('puppeteer-extra-plugin-stealth');
const fs = require('fs');
const path = require('path');

// Configure stealth plugin with additional options
puppeteer.use(StealthPlugin());

const admin = require('firebase-admin');

const dotenv = require('dotenv');
dotenv.config();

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

// More realistic and recent user agent
const USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

// Launch browser once and reuse
let browser;

async function initBrowser() {
    browser = await puppeteer.launch({
        // Use 'new' headless mode which is less detectable, or false for visible browser
        headless: 'new', // Change to false if you need to see the browser
        args: [
            '--no-sandbox',
            '--disable-setuid-sandbox',
            '--disable-blink-features=AutomationControlled',
            '--disable-web-security',
            '--disable-features=IsolateOrigins,site-per-process',
            '--disable-site-isolation-trials',
            '--disable-dev-shm-usage',
            '--disable-accelerated-2d-canvas',
            '--no-first-run',
            '--no-zygote',
            '--disable-gpu',
            '--disable-background-timer-throttling',
            '--disable-backgrounding-occluded-windows',
            '--disable-renderer-backgrounding',
            '--disable-features=TranslateUI',
            '--disable-ipc-flooding-protection',
            '--window-size=1920,1080',
            '--start-maximized',
            '--lang=en-US,en'
        ],
        ignoreHTTPSErrors: true,
        ignoreDefaultArgs: ['--enable-automation']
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
        const selector = req.query.selector; // For waiting only
        const screenshotSelector = req.query.screenshotSelector; // For screenshot target
        const hideSelector = req.query.hideSelector; // CSS selector to hide with CSS injection
        const waitForText = req.query.waitForText;
        const width = parseInt(req.query.width) || 1280;
        const height = parseInt(req.query.height) || 720;
        const delay = parseInt(req.query.delay) || 0;
        const fullPage = req.query.fullPage === 'true'; // defaults to true
        const debug = req.query.debug === 'true'; // Return debug info instead ofscreenshot
        const timeout = parseInt(req.query.timeout) || 30000;
        const format = req.query.format || 'png'; // 'png', 'jpeg', or 'webp'
        const quality = req.query.quality ? parseInt(req.query.quality) : undefined; // 0-100 for jpeg/webp
        const saveHtml = req.query.saveHtml === 'true'; // Save HTML to file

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
        
        // Enhanced anti-detection measures
        await page.evaluateOnNewDocument(() => {
            // Remove webdriver property
            Object.defineProperty(navigator, 'webdriver', { get: () => false });
            
            // Override the plugins property to use a custom getter
            Object.defineProperty(navigator, 'plugins', {
                get: () => [1, 2, 3, 4, 5]
            });
            
            // Override the languages property
            Object.defineProperty(navigator, 'languages', {
                get: () => ['en-US', 'en']
            });
            
            // Mock chrome runtime
            window.chrome = {
                runtime: {}
            };
            
            // Override permissions
            const originalQuery = window.navigator.permissions.query;
            window.navigator.permissions.query = (parameters) => (
                parameters.name === 'notifications' ?
                    Promise.resolve({ state: Notification.permission }) :
                    originalQuery(parameters)
            );
            
            // Mock WebGL vendor and renderer
            const getParameter = WebGLRenderingContext.prototype.getParameter;
            WebGLRenderingContext.prototype.getParameter = function(parameter) {
                if (parameter === 37445) {
                    return 'Intel Inc.';
                }
                if (parameter === 37446) {
                    return 'Intel Iris OpenGL Engine';
                }
                return getParameter.call(this, parameter);
            };
            
            // Mock canvas fingerprinting
            const toBlob = HTMLCanvasElement.prototype.toBlob;
            const toDataURL = HTMLCanvasElement.prototype.toDataURL;
            const getImageData = CanvasRenderingContext2D.prototype.getImageData;
            
            // Add noise to canvas fingerprinting
            CanvasRenderingContext2D.prototype.getImageData = function() {
                const imageData = getImageData.apply(this, arguments);
                for (let i = 0; i < imageData.data.length; i += 4) {
                    imageData.data[i] += Math.floor(Math.random() * 3) - 1;
                }
                return imageData;
            };
        });
        
        // Set extra HTTP headers to look more realistic
        await page.setExtraHTTPHeaders({
            'Accept-Language': 'en-US,en;q=0.9',
            'Accept-Encoding': 'gzip, deflate, br',
            'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8',
            'Upgrade-Insecure-Requests': '1',
            'Sec-Fetch-Dest': 'document',
            'Sec-Fetch-Mode': 'navigate',
            'Sec-Fetch-Site': 'none',
            'Sec-Fetch-User': '?1',
            'Cache-Control': 'max-age=0'
        });
        
        // Set realistic viewport and screen dimensions
        await page.setViewport({ 
            width, 
            height,
            deviceScaleFactor: 1,
            hasTouch: false,
            isLandscape: width > height,
            isMobile: false
        });
        
        // Override navigator properties
        await page.evaluateOnNewDocument(() => {
            Object.defineProperty(navigator, 'hardwareConcurrency', { get: () => 8 });
            Object.defineProperty(navigator, 'deviceMemory', { get: () => 8 });
            Object.defineProperty(navigator, 'platform', { get: () => 'MacIntel' });
            Object.defineProperty(navigator, 'maxTouchPoints', { get: () => 0 });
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
        
        // Add random delay before navigation to mimic human behavior
        const preNavigationDelay = Math.floor(Math.random() * 1000) + 500; // 500-1500ms
        await new Promise(resolve => setTimeout(resolve, preNavigationDelay));
        
        // Navigate with realistic options
        await page.goto(decodedUrl, { 
            waitUntil: 'domcontentloaded', // Changed from networkidle2 to be less suspicious
            timeout,
            referer: 'https://www.google.com/' // Add referer to look like coming from search
        });
        
        // Wait a bit after page load to mimic reading time
        await new Promise(resolve => setTimeout(resolve, Math.floor(Math.random() * 500) + 200));

        // Inject CSS to hide elements if hideSelector is provided
        if (hideSelector) {
            const decodedHideSelector = decodeURIComponent(hideSelector);
            console.log('Hiding selector:', decodedHideSelector);
            await page.addStyleTag({
                content: `${decodedHideSelector} { display: none !important; visibility: hidden !important; opacity: 0 !important; }`
            });
            console.log('Selector hidden!');
        }

        // Wait for custom selector if provided (for waiting only, not screenshot)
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
        
        // Get element handle for screenshot if screenshotSelector is provided
        let screenshotElementHandle = null;
        if (screenshotSelector) {
            const decodedScreenshotSelector = decodeURIComponent(screenshotSelector);
            console.log('Waiting for screenshot selector:', decodedScreenshotSelector);
            await page.waitForSelector(decodedScreenshotSelector, { timeout });
            screenshotElementHandle = await page.$(decodedScreenshotSelector);
            if (!screenshotElementHandle) {
                throw new Error(`Element not found for screenshot selector: ${decodedScreenshotSelector}`);
            }
            console.log('Screenshot selector found!');
        }
        
        // Save HTML to file if requested (after all delays and waiting)
        if (saveHtml) {
            const htmlContent = await page.content();
            const htmlDir = path.join(__dirname, 'saved-html');
            
            // Create directory if it doesn't exist
            if (!fs.existsSync(htmlDir)) {
                fs.mkdirSync(htmlDir, { recursive: true });
            }
            
            // Generate filename from URL and timestamp
            const urlObj = new URL(decodedUrl);
            const hostname = urlObj.hostname.replace(/[^a-z0-9]/gi, '_');
            const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
            const filename = `${hostname}_${timestamp}.html`;
            const filepath = path.join(htmlDir, filename);
            
            fs.writeFileSync(filepath, htmlContent, 'utf8');
            console.log(`HTML saved to: ${filepath}`);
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
                htmlLength: pageContent.length,
                screenshotSelectorFound: screenshotElementHandle !== null
            });
        }
        
        const screenshotOptions = { 
            type: format === 'jpg' ? 'jpeg' : format, // normalize 'jpg' to 'jpeg'
            encoding: 'binary'
        };
        
        // Add quality option for jpeg/webp formats
        if ((format === 'jpeg' || format === 'jpg' || format === 'webp') && quality !== undefined) {
            screenshotOptions.quality = Math.max(0, Math.min(100, quality));
        }
        
        // If screenshotSelector is provided, screenshot only that element, otherwise screenshot the page
        let screenshot;
        if (screenshotElementHandle) {
            console.log('Taking screenshot of element with selector:', screenshotSelector);
            screenshot = await screenshotElementHandle.screenshot(screenshotOptions);
        } else {
            // Add fullPage option only for page screenshots
            screenshotOptions.fullPage = fullPage;
            screenshot = await page.screenshot(screenshotOptions);
        }
        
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
        console.log('  - selector: CSS selector to wait for before taking screenshot (does not affect what is screenshotted)');
        console.log('  - screenshotSelector: CSS selector - if provided, screenshots ONLY this element (otherwise screenshots the page)');
        console.log('  - hideSelector: CSS selector - elements matching this selector will be hidden with CSS before screenshot');
        console.log('  - waitForText: Text to wait for before taking screenshot');
        console.log('  - width: Viewport width (default: 1280)');
        console.log('  - height: Viewport height (default: 720)');
        console.log('  - delay: Delay in ms before taking screenshot (default: 0)');
        console.log('  - fullPage: Capture full page (default: false, set to "true" to enable) - only applies when no screenshotSelector is provided');
        console.log('  - timeout: Custom timeout in ms (default: 30000)');
        console.log('  - format: Image format - "png", "jpeg"/"jpg", or "webp" (default: "png")');
        console.log('  - quality: Image quality 0-100 for jpeg/webp (optional)');
        console.log('  - saveHtml: Save the page HTML to a local file (set to "true") - saved in saved-html/ directory');
        console.log('  - debug: Return JSON with console logs and page info instead of screenshot (set to "true")');
    });
});
