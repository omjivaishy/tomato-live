import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { config } from '../../config.ts';
import { pool } from '../../db.ts';
import { limits } from '../../rate-limit.ts';
import { requireRole } from '../auth/guard.ts';
import { askGemini } from './gemini.ts';
import { orderFacts, resolveOrder, runTool } from './tools.ts';

const security = [{ bearer: [] }];

/** A safety net against the most harmful inventions. */
export function contradicts(answer: string, status: string) {
  const claims = (words: string) => new RegExp(`\\b(has been|was|is|been) ${words}\\b`, 'i').test(answer);
  if (status !== 'DELIVERED' && claims('delivered')) return true;
  if (status !== 'CANCELLED' && claims('cancell?ed')) return true;
  return !['PICKED_UP', 'DELIVERED'].includes(status) && claims('picked up');
}

function template(f: Awaited<ReturnType<typeof orderFacts>>) {
  const eta = f.eta_minutes === null ? '' : ` Estimated arrival in about ${f.eta_minutes} minutes.`;
  return `Your order status is ${f.status}. ${f.delay.explanation}${eta}`;
}

export const supportRoutes: FastifyPluginAsyncZod = async (app) => {
  app.post('/api/support/ask', {
    config: limits.support,
    onRequest: requireRole('customer', 'admin'),
    schema: {
      tags: ['support'], security,
      body: z.object({ question: z.string().trim().min(1).max(500), order_id: z.uuid().optional() }),
    },
  }, async (req) => {
    const orderId = await resolveOrder(req.user, req.body.order_id);
    const facts = await orderFacts(orderId);
    let answer = template(facts);
    let source = 'template';
    let tools = ['get_order_status', 'get_delay_reason'];

    if (config.LLM_API_KEY) {
      try {
        const reply = await askGemini(req.body.question, (name) => runTool(name, facts));
        if (contradicts(reply.answer, facts.status)) throw new Error('Answer contradicts the order status');
        ({ answer, used: tools } = reply);
        source = 'llm';
      } catch (err) {
        req.log.warn({ err }, 'using the template answer');
      }
    }
    return { answer, source, tools_used: tools, order_id: orderId, status: facts.status, delay_reason: facts.delay.code };
  });

  app.get('/api/admin/delays', { onRequest: requireRole('admin'), schema: { tags: ['admin'], security } }, async () => {
    const { rows } = await pool.query(
      `SELECT id FROM orders WHERE status NOT IN ('DELIVERED','CANCELLED') AND created_at > now() - interval '24 hours'
       ORDER BY created_at LIMIT 100`);
    const delayed = [];
    const summary: Record<string, number> = {};
    for (const { id } of rows) {
      const { status, delay } = await orderFacts(id);
      if (!delay.delayed) continue;
      summary[delay.code] = (summary[delay.code] ?? 0) + 1;
      delayed.push({ order_id: id, status, reason: delay.code });
    }
    return { checked: rows.length, summary, orders: delayed };
  });
};
