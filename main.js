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
    try {
        const page = await browser.newPage();
        await page.setViewport({ width: 1280, height: 720 });
        
        await page.goto('https://www.google.com', { 
            waitUntil: 'networkidle2',
            timeout: 30000 
        });
        
        const screenshot = await page.screenshot({ 
            type: 'png',
            fullPage: false,
            encoding: 'binary'
        });
        
        await page.close();
        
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
    app.listen(PORT, () => {
        console.log(`Server running at http://localhost:${PORT}`);
        console.log(`Screenshot endpoint: http://localhost:${PORT}/screenshot`);
    });
});
