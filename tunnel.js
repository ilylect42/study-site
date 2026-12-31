const localtunnel = require('localtunnel');
const subdomain = process.env.LT_SUBDOMAIN || 'xingguang-study-2026';
const port = Number(process.env.PORT || 3000);
(async () => {
  try {
    const tunnel = await localtunnel({ port, subdomain, local_host: '127.0.0.1' });
    console.log('PUBLIC_URL=' + tunnel.url);
    tunnel.on('close', () => console.log('tunnel closed'));
  } catch (e) { console.log('TUNNEL_ERR=' + e.message); }
})();
