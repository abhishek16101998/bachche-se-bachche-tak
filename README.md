# Bachche se Bachche tak

**Learn from a classmate, in the language you think in.**

A voice-first app for engineering classrooms in India. Students record one-minute spoken explanations of a topic in Hindi, Punjabi, English or Hinglish. The teacher approves the good ones by voice. When another student is stuck, they hear a classmate explain it the way they talk, and can ask follow-up questions by speaking.

Built for **India Runs on Voice** (Scaler × Wispr Flow), Inclusive education theme.

## Run it (one command)

```bash
docker compose up --build
```

Open **http://localhost:3000** in **Chrome or Edge** and allow the microphone.

- No API keys needed. Without a key the app runs in **demo mode** with built-in checks and answers, and says so on screen.
- Without Docker: `node server.js` (Node 18 or newer, no `npm install` needed).
- Tests: `npm test`

Speech recognition needs a secure page: `localhost` works, and any hosted version must use `https`.

## Try this (2 minutes)

Pick a user on the first screen. The demo class is preloaded.

**As the teacher (Dr. Vishal Gupta)**, tap the mic and say:
1. *"Aaj recursion padhaya, sab kal tak ek minute mein record karo"* → the app shows the assignment and asks *"Sabko bhej doon?"*. Say *"haan"*.
2. *"Aman wala approve karo"* → Aman and Amar both have a recording waiting, so it asks *"Aapne Aman bola ya Amar bola?"* instead of guessing.
3. *"Priya wala reject, base case galat hai"* → Priya's recording (flagged *Possible mistake: base case*) is rejected, and she gets that comment.
4. *"Is hafte kya mushkil laga?"* → a spoken summary of where the class is stuck.

**As a student (try Rohit or Amar)**:
1. Tap the mic and say *"Mujhe recursion samajh nahi aaya"* → explanations from classmates, in your language first. Say *"haan"* to listen.
2. Ask a follow-up: *"Base case kyun zaroori hai?"*
3. Under **To record**, record your own explanation. When you stop, say *"submit"* or *"dobara"*.

Seeded explanations have no audio file yet, so the app reads their transcript aloud (marked *sample voice*). New recordings play the student's real voice.

## How voice works

| Step | What's used | Needs a key? |
|---|---|---|
| Speech to text (Hindi, Punjabi, English, mixed) | Browser speech recognition (`hi-IN`, `pa-IN`, `en-IN`) | No |
| Hindi/Gurmukhi output → Roman Hinglish | `lib/translit.js` | No |
| Understanding commands | Rule-based Hinglish parser, `lib/brain.js` | No |
| Checking explanations, answering follow-ups | Built-in rules and answers (demo), or an AI model | Optional |
| Speaking back | Browser speech synthesis | No |
| Recording | Browser `MediaRecorder` | No |

### Optional live AI

Set one key (see `.env.example`), then `docker compose up --build`:

```bash
ANTHROPIC_API_KEY=... docker compose up --build
# or any OpenAI-compatible service (OpenAI, Gemini, Sarvam, a local model):
OPENAI_API_KEY=... OPENAI_BASE_URL=https://... AI_MODEL=... docker compose up --build
```

If the AI call fails or is slow, the app falls back to the built-in checks automatically. The AI never approves anything: only the teacher does.

## When things go wrong

| Problem | What the app does |
|---|---|
| Noisy hostel or corridor | Live warning while recording; if it's mostly noise: *"Thoda shor hai, shaant jagah se dobara bolo"* |
| Silence or under 10 seconds | *"Kuch sunai nahi diya… phir se try karo"*, nothing is saved |
| Accents and technical words | Matches spellings like *rikarsan*, *stak*, *रिकर्शन*; always shows what it heard |
| Hindi or Gurmukhi script from the recogniser | Converted to Roman script, never forced into one language |
| Similar names (Aman/Amar) | Asks which one before acting |
| Voice fails twice in a row | Shows a typing box |
| No transcript but audio recorded | Asks for one typed line, keeps the audio |
| Off-topic recording | Flagged *"Topic se match nahi karta"* for the teacher |
| Punjabi recognition not available | Falls back to Hindi recognition |
| No AI key, or AI down | Built-in checks and answers |

## Rules built in

- Only teacher-approved recordings are visible to other students, only within the same class.
- Students give consent before their first recording.
- The AI only flags; it never approves or rejects.

## Project layout

```
server.js          HTTP server and API (Node standard library only)
lib/brain.js       Hinglish command parser, explanation checks, follow-up answers, ranking, insights
lib/translit.js    Devanagari / Gurmukhi → Roman script
lib/llm.js         Optional AI (Anthropic or OpenAI-compatible), with fallback
lib/seed.js        Demo class, students and explanations
public/voice.js    Speech recognition, speech synthesis, recording, noise detection
public/app.js      Teacher and student screens
tests/             Unit tests for the parser and checks
```

Data is saved in `data/` (a Docker volume). Use **Reset demo** at the bottom of any screen to restore the demo data.

## License

MIT
