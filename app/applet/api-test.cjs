const http = require('http');

const body = JSON.stringify({
  userInput: "测试问题",
  sessionId: "test-session-456"
});

const req = http.request({
  hostname: 'localhost',
  port: 3000,
  path: '/api/chat',
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(body)
  }
}, (res) => {
  res.on('data', (d) => process.stdout.write(d));
});

req.write(body);
req.end();
