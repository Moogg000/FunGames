// FunGames · 本地预览服务器
// 监听 127.0.0.1:8787，静态托管当前目录
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = 8787;
const HOST = '127.0.0.1';
const ROOT = path.resolve(process.cwd());

const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.ico': 'image/x-icon',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
    '.svg': 'image/svg+xml',
    '.txt': 'text/plain; charset=utf-8'
};

const server = http.createServer((req, res) => {
    let pathname;
    try {
        const parsed = new URL(req.url || '/', `http://${HOST}:${PORT}`);
        pathname = decodeURIComponent(parsed.pathname);
    } catch (err) {
        res.writeHead(400);
        res.end('Bad Request');
        return;
    }
    const relPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    const filePath = path.resolve(ROOT, relPath);
    // 防止目录遍历
    if (!filePath.startsWith(ROOT + path.sep) && filePath !== ROOT) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
    }

    fs.stat(filePath, (err, stats) => {
        if (err || !stats.isFile()) {
            res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
            res.end('404 Not Found');
            return;
        }

        const ext = path.extname(filePath).toLowerCase();
        res.writeHead(200, {
          'Content-Type': MIME[ext] || 'application/octet-stream',
          // 开发预览必须始终拿到最新文件，否则改完样式要手动强刷。
          'Cache-Control': 'no-store'
        });
        fs.createReadStream(filePath).pipe(res);
    });
});

server.listen(PORT, HOST, () => {
    console.log(`Preview server running at http://${HOST}:${PORT}/`);
    console.log(`Serving directory: ${ROOT}`);
});
