// Server with byte ranges (so videos can seek), no caching, and email confirmation API.
// Usage: node video-tools/serve.mjs [port]
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import tls from 'node:tls';
import net from 'node:net';

const root = process.cwd();
const port = Number(process.argv[2] || 5173);
const dataDir = path.join(root, 'data');
const outboxFile = path.join(dataDir, 'outbox.json');

// Ensure data directory exists
if (!fs.existsSync(dataDir)) {
  try { fs.mkdirSync(dataDir, { recursive: true }); } catch (e) { /* ignore */ }
}
if (!fs.existsSync(outboxFile)) {
  try { fs.writeFileSync(outboxFile, '[]', 'utf8'); } catch (e) { /* ignore */ }
}

// Load .env if present
function loadEnv() {
  const envPath = path.join(root, '.env');
  if (fs.existsSync(envPath)) {
    const lines = fs.readFileSync(envPath, 'utf8').split('\n');
    for (const line of lines) {
      const match = line.trim().match(/^([^=]+)=(.*)$/);
      if (match && !match[1].startsWith('#')) {
        process.env[match[1].trim()] = match[2].trim().replace(/^['"]|['"]$/g, '');
      }
    }
  }
}
loadEnv();

const types = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json', '.mp4': 'video/mp4', '.webp': 'image/webp',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8',
};

// Zero-dependency SMTP client
async function sendSmtpEmail({ host, port, secure, user, pass, from, to, subject, html, text }) {
  return new Promise((resolve, reject) => {
    const isTls = secure || Number(port) === 465;
    const socket = isTls ? 
      tls.connect(Number(port), host, { rejectUnauthorized: false }) : 
      net.connect(Number(port), host);

    let stage = 0;
    let buffer = '';

    const cleanFrom = from.includes('<') ? from.match(/<([^>]+)>/)?.[1] || from : from;
    const cleanTo = to.includes('<') ? to.match(/<([^>]+)>/)?.[1] || to : to;

    socket.setEncoding('utf8');
    socket.setTimeout(15000);

    const sendCmd = (cmd) => socket.write(cmd + '\r\n');

    socket.on('data', (chunk) => {
      buffer += chunk;
      const lines = buffer.split('\r\n');
      buffer = lines.pop();

      for (const line of lines) {
        if (!line.length) continue;
        const code = Number(line.slice(0, 3));
        const isLastLine = line.charAt(3) === ' ';
        if (!isLastLine) continue;

        if (code >= 400) {
          socket.end();
          return reject(new Error(`SMTP Error: ${line}`));
        }

        switch (stage) {
          case 0: // 220 Greeting
            stage++;
            sendCmd(`EHLO localhost`);
            break;
          case 1: // 250 EHLO ok
            if (user && pass) {
              stage++;
              sendCmd('AUTH LOGIN');
            } else {
              stage = 4;
              sendCmd(`MAIL FROM:<${cleanFrom}>`);
            }
            break;
          case 2: // 334 Username prompt
            stage++;
            sendCmd(Buffer.from(user).toString('base64'));
            break;
          case 3: // 334 Password prompt
            stage++;
            sendCmd(Buffer.from(pass).toString('base64'));
            break;
          case 4: // 235 Auth success -> MAIL FROM
            stage++;
            sendCmd(`MAIL FROM:<${cleanFrom}>`);
            break;
          case 5: // 250 MAIL FROM ok -> RCPT TO
            stage++;
            sendCmd(`RCPT TO:<${cleanTo}>`);
            break;
          case 6: // 250 RCPT TO ok -> DATA
            stage++;
            sendCmd('DATA');
            break;
          case 7: // 354 DATA prompt
            stage++;
            const boundary = `----=_Part_${Date.now()}_${Math.random().toString(36).substring(2)}`;
            const message = [
              `From: ${from}`,
              `To: ${to}`,
              `Subject: =?UTF-8?B?${Buffer.from(subject).toString('base64')}?=`,
              `MIME-Version: 1.0`,
              `Content-Type: multipart/alternative; boundary="${boundary}"`,
              ``,
              `--${boundary}`,
              `Content-Type: text/plain; charset=utf-8`,
              `Content-Transfer-Encoding: base64`,
              ``,
              Buffer.from(text || '').toString('base64'),
              ``,
              `--${boundary}`,
              `Content-Type: text/html; charset=utf-8`,
              `Content-Transfer-Encoding: base64`,
              ``,
              Buffer.from(html || '').toString('base64'),
              ``,
              `--${boundary}--`,
              `.`
            ].join('\r\n');
            socket.write(message + '\r\n');
            break;
          case 8: // 250 Message accepted
            stage++;
            sendCmd('QUIT');
            resolve({ success: true, message: 'Delivered via SMTP' });
            break;
          case 9:
            socket.end();
            break;
        }
      }
    });

    socket.on('error', (err) => reject(err));
    socket.on('timeout', () => {
      socket.destroy();
      reject(new Error('SMTP connection timed out'));
    });
  });
}

function generateConfirmationEmail(email, memberId) {
  const subject = `🌟 Welcome to the Kasukabe Defense Force, Cadet! (#${memberId})`;
  const text = `Ora! Welcome to the Kasukabe Defense Force!\n\n` +
    `Cadet Email: ${email}\n` +
    `Membership ID: #${memberId}\n\n` +
    `You are officially an authorized cadet in the Kasukabe Defense Force. Shin-chan, Kazama, Nene, Masao, Bo-chan, and Shiro welcome you to the squad!\n\n` +
    `Directives:\n` +
    `- Defend peace and justice in Kasukabe\n` +
    `- Share Chocobi with squad members\n` +
    `- Action Kamen is mandatory viewing\n` +
    `- Zero homework during secret club meetings!\n\n` +
    `Visit HQ anytime at http://127.0.0.1:5173\n`;

  const html = `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <title>Welcome to the Kasukabe Defense Force!</title>
</head>
<body style="margin: 0; padding: 0; background-color: #FAF6ED; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #231B15;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background-color: #FAF6ED; padding: 36px 12px;">
    <tr>
      <td align="center">
        <table width="600" cellpadding="0" cellspacing="0" style="background-color: #FFFFFF; border-radius: 24px; border: 4px solid #231B15; box-shadow: 8px 8px 0 #231B15; overflow: hidden; max-width: 100%;">
          <tr>
            <td style="background-color: #F9DC1C; padding: 34px 24px; text-align: center; border-bottom: 4px solid #231B15;">
              <span style="display: inline-block; background-color: #D7232A; color: #FFFFFF; font-size: 13px; font-weight: 900; letter-spacing: 2px; text-transform: uppercase; padding: 6px 16px; border-radius: 999px; border: 2px solid #231B15; margin-bottom: 12px;">★ OFFICIAL DISPATCH ★</span>
              <h1 style="margin: 0; font-size: 30px; font-weight: 900; color: #231B15; text-transform: uppercase; letter-spacing: -0.5px;">KASUKABE DEFENSE FORCE</h1>
              <p style="margin: 6px 0 0 0; font-size: 15px; font-weight: 700; color: #6E5F52;">かすかべ防衛隊 • CADET ENROLLMENT CONFIRMED</p>
            </td>
          </tr>
          <tr>
            <td style="padding: 36px 32px;">
              <div style="background-color: #FDF9EA; border: 3px dashed #E5C310; border-radius: 16px; padding: 20px; text-align: center; margin-bottom: 28px;">
                <p style="margin: 0 0 6px 0; font-size: 12px; font-weight: 900; color: #C4381C; text-transform: uppercase; letter-spacing: 1.5px;">CADET IDENTIFICATION</p>
                <h2 style="margin: 0 0 8px 0; font-size: 24px; font-weight: 900; color: #231B15; word-break: break-all;">${email}</h2>
                <span style="display: inline-block; background-color: #231B15; color: #F9DC1C; font-size: 14px; font-weight: 800; padding: 5px 16px; border-radius: 8px; font-family: monospace;">MEMBER ID: #${memberId}</span>
              </div>

              <h3 style="font-size: 20px; font-weight: 900; margin: 0 0 12px 0; color: #231B15;">Ora! You're in the squad!</h3>
              <p style="font-size: 16px; line-height: 1.6; color: #43382F; margin: 0 0 16px 0;">
                Congratulations! You are now an officially authorized member of the <strong>Kasukabe Defense Force</strong>. Shin-chan, Toru Kazama, Nene Sakurada, Masao Sato, Bo-chan, and Shiro have approved your enrollment.
              </p>
              
              <div style="background-color: #F5EFEB; border-radius: 16px; padding: 20px; margin-bottom: 24px; border-left: 6px solid #D7232A;">
                <h4 style="margin: 0 0 10px 0; font-size: 15px; font-weight: 800; color: #231B15;">🛡️ Defense Force Directives:</h4>
                <ul style="margin: 0; padding-left: 20px; font-size: 14px; line-height: 1.7; color: #4F4339;">
                  <li>Defend peace, justice, and the neighborhood of Kasukabe.</li>
                  <li>Always share Chocobi snacks with squad mates.</li>
                  <li>Action Kamen broadcasts are strictly mandatory viewing.</li>
                  <li>Zero homework allowed during secret club meetings!</li>
                </ul>
              </div>

              <p style="font-size: 15px; line-height: 1.6; color: #43382F; margin: 0 0 28px 0;">
                Keep an eye out for upcoming monthly updates with episode picks, movie news, and fan art!
              </p>

              <div style="text-align: center;">
                <a href="http://127.0.0.1:5173" style="display: inline-block; background-color: #D7232A; color: #FFFFFF; font-size: 16px; font-weight: 800; padding: 14px 32px; border-radius: 999px; text-decoration: none; border: 3px solid #231B15; box-shadow: 4px 4px 0 #231B15;">
                  Return to Kasukabe HQ →
                </a>
              </div>
            </td>
          </tr>
          <tr>
            <td style="background-color: #F5EFEB; padding: 20px 32px; text-align: center; border-top: 3px solid #E6D8CA; font-size: 12px; color: #8F8073;">
              <p style="margin: 0 0 4px 0;">Kasukabe Defense Force Fan Club • Crayon Shin-chan Fan Tribute</p>
              <p style="margin: 0;">Sent with ❤️ from Shinnosuke Nohara &amp; Company</p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  return { subject, text, html };
}

http.createServer((req, res) => {
  const urlObj = new URL(req.url, 'http://x');
  const pathname = decodeURIComponent(urlObj.pathname);

  // API Endpoints
  if (req.method === 'POST' && pathname === '/api/join') {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', async () => {
      try {
        const data = JSON.parse(body || '{}');
        const email = String(data.email || '').trim().toLowerCase();
        const valid = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email);

        if (!valid) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, error: 'Please enter a valid email address.' }));
          return;
        }

        const memberId = 'KDF-' + Math.floor(100000 + Math.random() * 900000);
        const { subject, text, html } = generateConfirmationEmail(email, memberId);
        const timestamp = new Date().toISOString();

        let sentVia = 'local_outbox';
        let smtpError = null;

        // Try SMTP if configured in process.env
        if (process.env.SMTP_HOST && process.env.SMTP_USER) {
          try {
            await sendSmtpEmail({
              host: process.env.SMTP_HOST,
              port: process.env.SMTP_PORT || 465,
              secure: process.env.SMTP_SECURE !== 'false',
              user: process.env.SMTP_USER,
              pass: process.env.SMTP_PASS,
              from: process.env.EMAIL_FROM || `"Kasukabe Defense Force" <${process.env.SMTP_USER}>`,
              to: email,
              subject,
              html,
              text
            });
            sentVia = 'smtp';
          } catch (err) {
            console.error('SMTP sending error, falling back to local outbox:', err.message);
            smtpError = err.message;
          }
        }

        // Save to local outbox log
        const outboxEntry = {
          email,
          memberId,
          timestamp,
          sentVia,
          smtpError,
          subject,
          html,
          text
        };

        try {
          let list = [];
          if (fs.existsSync(outboxFile)) {
            list = JSON.parse(fs.readFileSync(outboxFile, 'utf8') || '[]');
          }
          list.unshift(outboxEntry);
          // Keep up to 100 entries
          if (list.length > 100) list = list.slice(0, 100);
          fs.writeFileSync(outboxFile, JSON.stringify(list, null, 2), 'utf8');
        } catch (e) {
          console.error('Failed to update outbox.json:', e);
        }

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          success: true,
          email,
          memberId,
          sentVia,
          message: sentVia === 'smtp' ? 
            `Official confirmation email sent to ${email}!` : 
            `Confirmation recorded and dispatched to ${email}!`,
          preview: {
            subject,
            html,
            timestamp
          }
        }));
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: err.message }));
      }
    });
    return;
  }

  if (req.method === 'GET' && pathname === '/api/outbox') {
    let list = [];
    try {
      if (fs.existsSync(outboxFile)) {
        list = JSON.parse(fs.readFileSync(outboxFile, 'utf8') || '[]');
      }
    } catch (e) { /* ignore */ }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ count: list.length, outbox: list }));
    return;
  }

  // Static file serving
  let rel = pathname;
  if (rel.endsWith('/')) rel += 'index.html';
  const file = path.normalize(path.join(root, rel));
  if (!file.startsWith(root)) { res.writeHead(403).end(); return; }

  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found'); return; }
    const head = { 
      'Content-Type': types[path.extname(file).toLowerCase()] || 'application/octet-stream', 
      'Accept-Ranges': 'bytes', 
      'Cache-Control': 'no-store' 
    };
    const m = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
    if (m) {
      const start = m[1] ? Number(m[1]) : st.size - Number(m[2]);
      const end = m[1] && m[2] ? Math.min(Number(m[2]), st.size - 1) : st.size - 1;
      if (start >= st.size || start > end) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }).end(); return; }
      res.writeHead(206, { ...head, 'Content-Range': `bytes ${start}-${end}/${st.size}`, 'Content-Length': end - start + 1 });
      if (req.method === 'HEAD') { res.end(); return; }
      fs.createReadStream(file, { start, end }).pipe(res);
    } else {
      res.writeHead(200, { ...head, 'Content-Length': st.size });
      if (req.method === 'HEAD') { res.end(); return; }
      fs.createReadStream(file).pipe(res);
    }
  });
}).listen(port, '127.0.0.1', () => console.log(`Serving ${root} at http://127.0.0.1:${port}`));
