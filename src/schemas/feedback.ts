import { z } from 'zod';

export const feedbackInput = z.object({
  type: z.enum(['feature_request', 'bug_report', 'service_request', 'complaint', 'idea', 'general']),
  endpoint: z.string().optional(),
  message: z.string().min(1).max(2000),
  contact: z.string().max(200).optional(),
  /** What the caller is building or using AgentForge for (WP-11a). */
  context: z.string().max(500).optional(),
});

export type FeedbackInput = z.infer<typeof feedbackInput>;
