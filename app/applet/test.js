import fetch from 'node-fetch';

(async () => {
  const body = JSON.stringify({
    userInput: "测试问题",
    sessionId: "test-session-789"
  });

  try {
    const response = await fetch('http://localhost:3000/api/chat', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body
    });

    response.body.on('data', chunk => {
      console.log(chunk.toString());
    });
  } catch(e){
    console.error(e);
  }
})();
