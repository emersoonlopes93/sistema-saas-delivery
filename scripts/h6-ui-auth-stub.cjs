// Loopback-only Auth stub for the frontend suite. No database or provider calls.
const http = require('node:http');
const server = http.createServer((req, res) => {
  if (req.url === '/health') { res.end('ok'); return; }
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify({id:'user-1',aud:'authenticated',role:'authenticated',email:'gestor@pedehub.local'}));
});
server.listen(3998, '127.0.0.1');
