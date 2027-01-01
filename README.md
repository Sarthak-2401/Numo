# Numo

Numo is a browser-based email app where your phone number gives you a mailbox. On a default installation, a number ending in `5550101234` gets the address `5550101234@numo.local`. Sign in, enter another registered user's number, and exchange email in a conversation.

## Portfolio demo

Open [the demo](http://localhost:3000/demo) on a running installation, or select **Try demo login** on the sign-in screen. The direct link [Demo inbox](http://localhost:3000/demo/inbox) skips the welcome screen. The demo opens a fictional mailbox without signup, OTP, or access to any signed-in account.

1. Reply to Ajay, then open Maya’s conversation and download the Orbit meeting deck.
2. Choose **Ask Yana** and try **Total my receipt** or **Check for phishing**. Open a citation to inspect the sample email.
3. Try the scheduling suggestion, edit the draft, and approve it. Ask **Show my scheduled emails** to see the queue.
4. **Reset** restores the sample data. **Exit demo** clears the demo and returns to the welcome screen.

The demo simulates Yana and delivery in the browser. It never sends mail to external addresses. Changes use this tab’s session storage. Visitor-added attachments last until refresh. The queue processes due mail locally when you next view the demo inbox.

### Host the demo as a static portfolio project

From the project root, run these commands with Node.js and npm installed.

```powershell
npm --prefix web-client ci
npm --prefix web-client run build:demo
```

Publish only the contents of `web-client/dist-portfolio/` on a static host. For a service that builds from Git, set the project directory to `web-client`, the build command to `npm run build:demo`, and the output directory to `dist-portfolio`. This build uses relative assets and hash navigation, so it also works in a subfolder such as `/numo/`. Link your portfolio’s **Live demo** button to that folder, or append `#/inbox` to open the inbox directly. The demo needs no environment variables, database, Docker services or model server. Preview the standalone version locally with `npm --prefix web-client run dev:demo`.

For a ZIP upload on Amplify from Windows, run `npm --prefix web-client run package:demo`. This rebuilds the standalone demo and creates `web-client/numo-demo.zip` with `index.html` at the ZIP root and forward slashes in asset paths. Upload it as a **prebuilt app**, with the root directory set to `./`. Windows ZIP tools can store backslashes in entry names, causing `/assets/...` requests to return 404 even when the deployment succeeds.

## What you can do

- Read incoming and outgoing messages in one thread. On desktop, the conversation list stays beside the open thread. On a small screen, the thread opens full-screen.
- Search conversations by contact name or address. Start one by typing a phone number or email address, or pick a contact on browsers that support it.
- Track a message as it sends and retry a failed send without retyping it. An open inbox checks for new mail every three seconds.
- Edit your display name and manage mailbox aliases in Settings. Closing the tab keeps you signed in. Each new session expires 14 days after sign-in, or sooner if you sign out.

## Run Numo on your PC

Install and start Docker Desktop with Docker Compose. Open PowerShell in the folder containing [docker-compose.yml](docker-compose.yml). Docker runs the web app, API, databases, and mail listener together.

1. Create your private configuration file from [the example](.env.example). The command preserves an existing installation's settings.

   ```powershell
   if (!(Test-Path .env)) { Copy-Item .env.example .env }
   notepad .env
   ```

2. On a fresh installation, replace the sample `JWT_SECRET` with your own random value. Run this PowerShell command to copy a new secret to the clipboard, then paste it after `JWT_SECRET=` and save. Keep the same secret, database connection, and mailbox domain when restarting an existing installation.

   ```powershell
   $secretBytes = New-Object byte[] 32
   $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
   $rng.GetBytes($secretBytes)
   $rng.Dispose()
   [Convert]::ToBase64String($secretBytes) | Set-Clipboard
   ```

3. For a private test on your PC, use `NODE_ENV=development`, leave the three `TWILIO_` values empty, and add `RECOVERY_TEST_SMTP_HOST=mailpit` to your root `.env`. This enables the local SMS code and captures account emails in Mailpit. Start the services in the same PowerShell window.

   ```powershell
   docker compose --profile mail-testing up --build -d
   docker compose ps
   ```

4. Open Numo, enter a test phone number, select **Get OTP**, and choose **Get sign-in help** to see the local code. After verifying the phone, enter a test recovery address such as `first@example.test`. Open Mailpit, copy the eight-digit email code, and enter it in Numo to create your mailbox. Anyone with access to this test inbox can see its codes and links, so use it only for local testing. [Open Numo](http://localhost:3000) · [Open Mailpit](http://localhost:8025)

5. To try a conversation, repeat signup in a private browser window with a second test number and recovery address. In the first window, choose **Compose**, enter the second number, select **Start conversation**, and send a message.

Compose initializes PostgreSQL on first startup and keeps mailbox data in a named volume. Use `docker compose stop` to pause the app and `docker compose start` to resume it. If the page opens but sign-in fails, check the backend logs with `docker compose logs --tail=50 backend`. The API health endpoint is at [localhost:4000/api/health](http://localhost:4000/api/health).

## Signup and recovery

New users verify their phone number and an external recovery email before Numo creates their mailbox. Double-check the address before confirming the email code. Once confirmed, the recovery address is permanent. Accounts created in earlier versions enroll once at their next sign-in after verifying their phone. Their existing mail and original session expiry are preserved.

If SMS is unavailable, enter your registered phone number and choose **Sign in with recovery email**. Open the link in the email to sign in automatically and go straight to your conversations. Each link works once and expires in 15 minutes. Wait 60 seconds between requests; at most five requests are allowed per hour. A successfully delivered replacement invalidates the previous link. Failed sends show an error and preserve the previous link; you can retry immediately, subject to the hourly limit. This option works once the account has a verified recovery address.

For real email delivery, set `EXTERNAL_SMTP_USER` to your Gmail address and `EXTERNAL_SMTP_PASS` to its Google app password in the root `.env`. Leave `RECOVERY_TEST_SMTP_HOST` empty. Set `APP_PUBLIC_URL` to the Numo **web address** recipients can open, such as `http://localhost:3000` on the same PC or your public HTTPS web address. Apply the settings with `docker compose up --build -d`.

For Vite development, explicitly set `APP_PUBLIC_URL=http://localhost:5173` instead. The recovery URL must point at the full Numo app, where `/recover` serves `index.html`, with access to its API. The standalone portfolio demo cannot sign in to real accounts.

Recovery regression checks run with `npm --prefix backend test`, using an isolated database and captured messages. The mailer tests use a local SMTP server and never send external email. For the browser check, install Playwright in your test environment (or set `PLAYWRIGHT_MODULE` to its module path), have Microsoft Edge available, and run `npm --prefix backend run test:recovery:browser`. Use `BROWSER_CHANNEL=chrome` to test with Chrome instead. This starts its own Vite server on port 5188 and tests automatic sign-in, refresh persistence, invalid links, and a failed network request followed by retry against the isolated API.

## Yana, the local AI assistant

Select **Ask Yana** in the inbox. Ask “What amounts and due dates are on my travel invoices?” and open a supporting quote to read the original message. Follow up with “Add those amounts.” Yana can also work with text you paste, answer general questions and evaluate arithmetic expressions such as `(120 + 80) / 4`. For calculated answers, the chat shows the equation and any supporting quotes. **Enter** sends a message and **Shift+Enter** adds a line in both Yana and mail conversations.

Choose **Search mail** for a list of matches, or press Enter in the inbox search box. Results group messages into conversations, highlight search terms and link to the original emails.

Try **“Send a mail to Ajay saying I’ll be 10 minutes late.”** Yana looks up names you saved in Numo, including custom names on this device. If several saved contacts match, choose the intended address. Review the recipient, message and files, then select **Approve and send**. Yana can also draft a reply or follow-up, suggest a job application subject line, find a meeting deck, or attach a file from your PC.

For scheduled delivery, ask **“Draft and schedule an email to Ajay tomorrow at 9:15 AM IST about the launch”** or **“Schedule this email for 5 February at 6 PM.”** Yana uses India Standard Time (UTC+05:30) even if your device uses another time zone. Numeric dates use day/month/year. A time without a date means its next occurrence. Check the date and AM/PM, then select **Approve and schedule**. You can close the browser after approval. The backend must be running to deliver on time and picks up overdue messages when it restarts. Ask **“Show my scheduled emails”** to check delivery or failure status.

Select a message and ask **“Sum the amounts in this message”** or paste an itemized list with one amount per line. For example, rice 50, groceries 400, oil 79 and soap 40 give **50 + 400 + 79 + 40 = 569**. Clear itemized lists work with Ollama offline.

Try **“Show me unread emails from today”** or **“Which emails are flagged urgent?”** Use **Mark urgent** on a received message to flag it for your account. Incoming SMTP mail marked high priority is flagged automatically. Open a conversation or paste text and ask **“Summarize this chat”** for up to three short bullets. You can also request action items or ask **“Is this chat phishing?”** Yana checks excerpts from up to the latest 60 messages and highlights the strongest warning signs. Select a particular email to check it individually. The check examines wording and links locally without opening websites. It cannot verify the sender.

Ask “When did I last talk to Maya?” for the newest email you sent to or received from Maya. Yana shows the date and time in your browser’s time zone and links to that email. “When did Maya last email me?” checks incoming mail. In an open conversation, “When did we last talk?” uses that contact. These lookups work with Ollama offline.

Search uses PostgreSQL full-text ranking over subjects and message text, sender filters, and calendar ranges in the browser’s time zone. “Last week” means the previous Monday through Sunday. Both sent and received messages are eligible. Spam, trash and drafts are excluded. Attachment contents are outside the search scope.

For generated answers, run this from the project folder with Docker Desktop running:

```powershell
docker compose --profile inbox-ai up --build -d
docker compose logs -f ollama-pull
```

The first run downloads Ollama and the model, which stays in a Docker volume. If you use the Mailpit testing inbox, include `--profile mail-testing` in the startup command. Yana uses the current question and up to three recent turns to decide when to search your mailbox. For mailbox questions, it reads up to six matching email excerpts and links answers to supporting quotes. Totals cover the values shown in the answer. The backend verifies quoted inputs for calculations and evaluates the arithmetic. Mail search and plain arithmetic expressions also work while Ollama is offline.

The default model is `qwen2.5:3b`. To use another installed or downloadable local Ollama model, set `OLLAMA_MODEL` in the root `.env` and rerun the command. For a backend running outside Docker, start Ollama on your PC, run `ollama pull qwen2.5:3b`, and use the default local address `http://127.0.0.1:11434`. For a Docker backend using Ollama on the host instead, set `OLLAMA_BASE_URL=http://host.docker.internal:11434` and make sure the host Ollama service is reachable from Docker.

## Mail delivery

Use the paperclip in a conversation or in the expanded composer to send up to five files totaling 3 MiB per message. A message can contain just files. Click a filename in a message to download it. Numo stores file contents with the mailbox in PostgreSQL and includes the files when delivering to external addresses.

Mail between two registered Numo users stays in the configured PostgreSQL database. The default mailbox domain is `numo.local`.

- **Send to an external address.** Add `EXTERNAL_SMTP_USER` (your Gmail address) and `EXTERNAL_SMTP_PASS` (its app password) to the root `.env`, then run `docker compose up -d backend`. The backend sends through Gmail and sets the Numo mailbox as the reply-to address. These settings are optional for local conversations.
- **Receive incoming SMTP mail.** The listener accepts messages for registered mailboxes under `SMTP_DOMAIN` on port `2525`. To receive mail or replies from the public internet, use a domain you control and configure an inbound mail route to the listener.

## Project layout

| Location | Role | Default local port |
| --- | --- | --- |
| [web-client/](web-client/) | React and TypeScript interface, built with Vite and served by Nginx in Docker | 3000 in Docker, 5173 with Vite |
| [backend/](backend/) | Express API for sign-in, conversations, contacts, and settings | 4000 |
| [smtp-server/](smtp-server/) | Node.js SMTP listener that parses incoming mail and stores it in PostgreSQL | 2525 |
| [Database schema](backend/src/db/init.sql) | PostgreSQL tables for accounts, conversations, messages, and recipients | 5432 |
| [Compose services](docker-compose.yml) | Redis stores temporary registration data | 6379 |

The original Android client and installer are archived separately under `backups/android/android-client.zip` in the local workspace.

## Develop outside Docker

Use Node.js 22.12 or later and npm. Initialize a PostgreSQL database with [the schema](backend/src/db/init.sql). In the root `.env`, set `DATABASE_URL` to a connection reachable from your PC. For a local database, use `localhost` as the hostname. Set `REDIS_URL` to your Redis instance, or leave it empty to use the backend's in-memory store.

Open a terminal in each component you want to run. Run `npm ci` once in each directory, then `npm run dev`. The backend reads the root `.env` and applies the recovery tables automatically. For the standalone SMTP server, supply the same `DATABASE_URL` and `SMTP_DOMAIN` in its process environment or in `smtp-server/.env`. For Vite, set `APP_PUBLIC_URL=http://localhost:5173`. If you run Mailpit in Docker with the backend on the host, set `RECOVERY_TEST_SMTP_HOST=localhost` in development. Vite forwards `/api` to port `4000`. [Open the development web client](http://localhost:5173)

Run `npm run build` separately in `web-client`, `backend`, and `smtp-server` to build all three. The production web client uses `/api` on its own origin by default. Set `VITE_API_URL` at build time for a separately hosted API.
