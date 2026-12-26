import { config } from '../../config.ts';
import { declarations } from './tools.ts';

const SYSTEM = `You are Tomato's order support assistant. Answer only from tool results.
Never guess or invent a status, time, reason, refund or promise. If the tools do not say it, say you do not know.
Reply in the customer's language, in at most three short sentences.`;

/** Returns the model's answer and the tools it used. The first turn must call a tool. */
export async function askGemini(question: string, run: (name: string) => object) {
  const contents: any[] = [{ role: 'user', parts: [{ text: question }] }];
  const used: string[] = [];
  const deadline = AbortSignal.timeout(15_000);

  for (let turn = 0; turn < 4; turn++) {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${config.LLM_MODEL}:generateContent`, {
      method: 'POST',
      signal: deadline,
      headers: { 'content-type': 'application/json', 'x-goog-api-key': config.LLM_API_KEY! },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: SYSTEM }] },
        contents,
        tools: [{ functionDeclarations: declarations }],
        toolConfig: { functionCallingConfig: { mode: turn === 0 ? 'ANY' : 'AUTO' } },
      }),
    });
    if (!res.ok) throw new Error(`Gemini returned ${res.status}`);
    const content = ((await res.json()) as any).candidates?.[0]?.content;
    const parts: any[] = content?.parts ?? [];
    const calls = parts.filter((p) => p.functionCall).map((p) => p.functionCall);
    if (!calls.length) {
      const answer = parts.filter((p) => !p.thought).map((p) => p.text ?? '').join('').trim();
      if (!answer || !used.length) throw new Error('Gemini gave no grounded answer');
      return { answer, used };
    }
    // Sent back unchanged: it carries the thought signatures that Gemini requires.
    contents.push(content);
    contents.push({
      role: 'user',
      parts: calls.map((call) => {
        used.push(call.name);
        return { functionResponse: { id: call.id, name: call.name, response: run(call.name) } };
      }),
    });
  }
  throw new Error('Too many tool calls');
}
