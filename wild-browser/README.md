# 🎙️ Wild Browser

Your own web browser that runs on your **Mac Mini** and works on your **iPad** too.
It has built-in **AI tools**, an **extensions system**, **http/https** browsing,
and **device pairing** so other devices on your Wi-Fi can connect with a 6-digit code.

Built with plain HTML5 + Node.js — **zero npm packages to install**.

---

## ✅ Install on the Mac Mini

1. Make sure Node.js is installed (from https://nodejs.org — version 18 or newer).
2. Open Terminal in the `wild-browser` folder (right-click the folder → *New Terminal at Folder*).
3. Run:

   ```
   npm run dev
   ```

   (or just `node server.js` — same thing)

4. The Terminal shows something like:

   ```
   On this Mac:      http://localhost:8080
   From iPad/other:  http://192.168.1.42:8080
   Pairing code:     481562
   ```

5. Open **http://localhost:8080** in Safari or Chrome on the Mac.
6. To install it as a Mac app: in Safari go to **File → Add to Dock**
   (or in Chrome: menu → *Cast, Save and Share* → *Install page as app*).

## 📱 Install on the iPad (pairing)

1. Make sure the iPad is on the **same Wi-Fi** as the Mac Mini.
2. On the iPad, open Safari and go to the **From iPad/other** address shown in
   the Terminal (e.g. `http://192.168.1.42:8080`).
3. It asks for the **pairing code** — get it from the Terminal, or on the Mac
   tap the **📱** button inside Wild Browser.
4. After pairing, tap **Share ⬆ → Add to Home Screen**.
   Wild Browser now sits on your iPad home screen like a real app. 🎉

Pairing lasts 180 days per device. On the Mac you can make a new code or
un-pair every device from the 📱 panel (the code is only ever shown on the
Mac Mini itself, so guests can't pair without you).

## ✨ AI Tools

Tap **✨** to open the AI sidebar:

- **📝 Summarise page** – short summary of whatever you're reading
- **💡 Explain page** – explains it in simple terms
- **📌 Key points** – bullet-point highlights
- **Chat box** – ask anything; the current page is sent as context

Works out of the box with a free **offline summariser**. For real AI answers,
open **⚙️ Settings** and pick a provider:

| Provider | Key needed? | Get it at | Default model |
|---|---|---|---|
| Anthropic (Claude) | yes | console.anthropic.com | `claude-sonnet-5` |
| OpenAI | yes | platform.openai.com | `gpt-4o-mini` |
| Google Gemini | yes — **free tier** | aistudio.google.com | `gemini-2.0-flash` |
| Groq | yes — **free tier** | console.groq.com | `llama-3.3-70b-versatile` |
| OpenRouter | yes — **has free models** | openrouter.ai | `meta-llama/llama-3.3-70b-instruct:free` |
| Pollinations | **no key at all** | — | `openai` |
| Ollama (local) | **no key** — install the Ollama app on the Mac Mini (ollama.com), then `ollama pull llama3.2` | — | `llama3.2` |
| Offline summariser | no | built in | — |

Your keys are saved **per provider**, so you can keep your Anthropic and OpenAI
keys stored at the same time and switch between them (and the free ones) in two
taps. Keys are stored only in your own browser on your own device, and the model
box lets you use any model a provider offers (e.g. `claude-haiku-4-5-20251001`
for cheaper Claude, or another `:free` model on OpenRouter).

## 🧩 Extensions

Tap **🧩** for the extensions panel. Built-ins:

- 🌙 **Dark Mode** – dark-ify any website
- 🚫 **Hide Images** – text-only browsing
- 📖 **Reader Mode** – clean, distraction-free reading
- 🔢 **Word Count** – counts the words on the page

Press **▶ Run** to apply one to the current page, or turn on **Auto** to run it
on every page you visit.

You can also **create your own** extensions in CSS or JavaScript.
JS extensions get an `api` object:

```js
api.doc            // the page's document — change anything
api.css('...')     // inject CSS into the page
api.text()         // all the page's text
api.toast('hi')    // show a popup message
api.navigate(url)  // open a URL in the current tab
```

Example — highlight every link in yellow:

```js
api.css('a { background: yellow !important; color: black !important }');
```

## 🌐 How browsing works

Websites are loaded through the Mac Mini (`/proxy`), which lets any http/https
page render inside the app's tabs, follows redirects, and keeps simple cookies
per site. Heavy web apps (Gmail, YouTube…) may not fully work — this proxy
approach is great for reading, searching and news, not for logged-in app-style
sites.

## 🔒 Optional HTTPS

Wild Browser runs on http by default (fine for home Wi-Fi). To use https,
put certificate files in a `certs/` folder next to `server.js`:

```
certs/key.pem
certs/cert.pem
```

Self-signed certs work (`mkcert` is the easiest way to make ones your devices
trust). The server switches to https automatically on restart.

## Other stuff

- Change the port: `PORT=3000 node server.js`
- Paired-device tokens live in `wild-browser/data/` (not committed to git)
- App icons are generated automatically on first start
