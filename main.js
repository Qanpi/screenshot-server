const express = require('express');
const puppeteer = require('puppeteer');

const app = express();
const PORT = 3001;

// Launch browser once and reuse
let browser;

async function initBrowser() {
    browser = await puppeteer.launch({
        headless: true,
        args: ['--no-sandbox', '--disable-setuid-sandbox']
    });
    console.log('Browser launched');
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

        if (!url) {
            return res.status(400).json({ error: 'URL parameter is required' });
        }

        // Decode the URL in case it was encoded
        const decodedUrl = decodeURIComponent(url);
        console.log('Taking screenshot of:', decodedUrl);
        console.log('Options:', { width, height, delay, fullPage });
        
        // Use incognito context for clean state (no cookies/cache)
        context = await browser.createBrowserContext();
        page = await context.newPage();
        
        await page.setViewport({ width, height });
        
        await page.goto(decodedUrl, { 
            waitUntil: 'networkidle2',
            timeout: 30000 
        });

        // Wait for custom selector if provided
        if (selector) {
            const decodedSelector = decodeURIComponent(selector);
            console.log('Waiting for selector:', decodedSelector);
            await page.waitForSelector(decodedSelector, { timeout: 30000 });
            console.log('Selector found!');
        }

        // Wait for specific text to appear in the document
        if (waitForText) {
            const decodedText = decodeURIComponent(waitForText);
            console.log('Waiting for text:', decodedText);
            await page.waitForFunction(
                (text) => document.body.innerText.includes(text),
                { timeout: 30000 },
                decodedText
            );
            console.log('Text found!');
        }

        // Apply custom delay if specified
        if (delay > 0) {
            console.log(`Waiting ${delay}ms before screenshot...`);
            await new Promise(resolve => setTimeout(resolve, delay));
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
    });
});
