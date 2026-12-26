export const PACKAGE_NAME = 'modelseed-mcp';
export const PACKAGE_VERSION = '0.1.0';

export const DEFAULT_CONSOLE_ORIGIN = 'https://console.modelseed.dev';
export const DEFAULT_RU_API_ORIGIN = 'https://ruapi.modelseed.dev';
export const DEFAULT_GLOBAL_API_ORIGIN = 'https://api.modelseed.dev';
export const DEFAULT_SITE_RU_ORIGIN = 'https://modelseed.dev';
export const DEFAULT_SITE_EN_ORIGIN = 'https://en.modelseed.dev';

// Modelseed credit ledger constants: 500,000 quota units = $1.00 = 1,000 credits.
export const QUOTA_PER_USD = 500_000;
export const CREDITS_PER_USD = 1_000;
export const QUOTA_PER_CREDIT = 500;

export const SUPPORTED_PAYMENT_METHODS = Object.freeze({
  sbp: { gatewayMethod: 'lava', preferredMethod: 'sbp', labelRu: 'СБП / карты РФ (Lava)', labelEn: 'SBP / RU Cards (Lava)', minUsd: 1 },
  lava: { gatewayMethod: 'lava', preferredMethod: '', labelRu: 'Карта РФ / СБП (Lava)', labelEn: 'RU Card / SBP (Lava)', minUsd: 1 },
  bybit: { gatewayMethod: 'bybit', preferredMethod: '', labelRu: 'Bybit Pay (0% комиссия)', labelEn: 'Bybit Pay (0% fee)', minUsd: 1 },
  usdt: { gatewayMethod: 'coinso', preferredMethod: '', labelRu: 'USDT (крипта)', labelEn: 'USDT (Crypto)', minUsd: 1 },
  coinso: { gatewayMethod: 'coinso', preferredMethod: '', labelRu: 'USDT (Coinso)', labelEn: 'USDT (Coinso)', minUsd: 1 },
  nowpayments: { gatewayMethod: 'nowpayments', preferredMethod: '', labelRu: 'USDT (NOWPayments)', labelEn: 'USDT (NOWPayments)', minUsd: 2 },
  binance: { gatewayMethod: 'binance', preferredMethod: '', labelRu: 'Binance Pay (от 0.50 USDT)', labelEn: 'Binance Pay (from 0.50 USDT)', minUsd: 1 },
});
