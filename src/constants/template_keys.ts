const TEMPLATE_KEYS = ['winback', 'khata'] as const;

export type TemplateKey = (typeof TEMPLATE_KEYS)[number];

export default TEMPLATE_KEYS;
