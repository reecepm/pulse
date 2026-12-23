const port = Number(process.argv[2] ?? 8103);
const sound = (ms: number) => Buffer.alloc(ms * 48, 7).toString("base64");
type State = { gemini: boolean; heard: number; asked: boolean; replies: number };
Bun.serve<State>({
  port,
  hostname: "127.0.0.1",
  fetch(req, server) {
    const url = new URL(req.url);
    const gemini = url.pathname.startsWith("/ws/");
    const key = gemini ? req.headers.get("x-goog-api-key") : req.headers.get("authorization");
    if (url.pathname.endsWith("/client_secrets")) return Response.json({ value: "ek_1" });
    if (!key || key === "Bearer ") return new Response("no key", { status: 401 });
    return server.upgrade(req, { data: { gemini, heard: 0, asked: false, replies: 0 } }) ? undefined : new Response("not here", { status: 400 });
  },
  websocket: {
    message(ws, raw) {
      const m = JSON.parse(String(raw));
      const d = ws.data;
      const say = (o: unknown) => ws.send(JSON.stringify(o));
      const audio = m.type === "input_audio_buffer.append" ? m.audio : m.realtimeInput?.audio?.data;
      if (audio === undefined) console.log(JSON.stringify(m));
      if (audio !== undefined) {
        d.heard += Buffer.from(audio, "base64").length;
        if (d.heard < 9600 || d.asked) return;
        d.asked = true;
        if (d.gemini) {
          say({ serverContent: { inputTranscription: { text: "Are you open on Monday?" } } });
          say({ toolCall: { functionCalls: [{ id: "c1", name: "hours", args: { day: "Monday" } }] } });
          return;
        }
        say({ type: "input_audio_buffer.speech_started", item_id: "u1" });
        say({ type: "conversation.item.added", item: { id: "u1", type: "message", role: "user", content: [{ type: "input_audio" }] } });
        say({ type: "response.created", response: { id: "r1" } });
        say({ type: "conversation.item.input_audio_transcription.completed", item_id: "u1", transcript: "Are you open on Monday?" });
        say({ type: "response.done", response: { id: "r1", status: "completed", output: [{ type: "function_call", call_id: "c1", name: "hours", arguments: '{"day":"Monday"}' }], usage: { input_tokens: 10, output_tokens: 5 } } });
        return;
      }
      if (m.setup) return say({ setupComplete: {} });
      if (m.type === "session.update") return say({ type: "session.updated" });
      if (m.toolResponse) {
        for (let i = 0; i < 5; i++) say({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: "audio/pcm;rate=24000", data: sound(100) } }] } } });
        say({ serverContent: { outputTranscription: { text: "Yes, from 9 to 17." } } });
        return say({ serverContent: { turnComplete: true }, usageMetadata: { promptTokenCount: 20, responseTokenCount: 9 } });
      }
      if (m.type === "conversation.item.create") return say({ type: "conversation.item.added", item: { id: "x", type: m.item.type } });
      if (m.type === "response.create") {
        say({ type: "response.created", response: { id: "r2" } });
        for (let i = 0; i < 5; i++) say({ type: "response.output_audio.delta", item_id: "a1", response_id: "r2", delta: sound(100) });
        say({ type: "response.output_audio_transcript.delta", item_id: "a1", response_id: "r2", delta: "Yes, from 9 to 17." });
        say({ type: "response.done", response: { id: "r2", status: "completed", output: [], usage: { input_tokens: 20, output_tokens: 9 } } });
      }
    },
  },
});
