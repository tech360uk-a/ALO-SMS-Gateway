import type { AloProductIdentity } from '../tokens';
import { ALO_PRODUCTS } from '../tokens';

/**
 * Example product configuration showing how any ALO Labs platform inherits
 * the parent brand identity while retaining its own recognizable label & domain.
 */
export function getProductConfig(id: keyof typeof ALO_PRODUCTS): AloProductIdentity {
  return ALO_PRODUCTS[id];
}

export const GATEWAY_CONFIG = getProductConfig('alo-gateway');
export const AI_PLATFORM_CONFIG = getProductConfig('alo-ai');
export const AGENTOS_CONFIG = getProductConfig('alo-agentos');
