const http = require('http');

const body = JSON.stringify({
  userInput: "测试问题",
  sessionId: "test-session-123",
  planId: "f07973dc-45de-4bfe-9856-11f26a111222" // fake previous plan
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

req.on('error', (e) => {
  console.error(`problem with request: ${e.message}`);
});

req.write(body);
req.end();
