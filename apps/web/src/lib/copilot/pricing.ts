/** Pay as you go: provider list cost plus 10%. */
export const COPILOT_MARKUP = 1.1;

/** Prepaid top-ups sold through the CoinPay checkout (plan_payments.plan ids). */
export const COPILOT_TOPUPS = [
  { id: 'copilot_credit_5', priceUsd: 5 },
  { id: 'copilot_credit_20', priceUsd: 20 },
  { id: 'copilot_credit_50', priceUsd: 50 },
] as const;
export type CopilotTopupId = (typeof COPILOT_TOPUPS)[number]['id'];
export const copilotTopup = (id: string) => COPILOT_TOPUPS.find((one) => one.id === id) ?? null;

export const formatUsd = (micros: number): string => `$${(micros / 1_000_000).toFixed(2)}`;
