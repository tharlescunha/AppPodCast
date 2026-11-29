import { XMLValidator } from 'fast-xml-parser';
import { expect } from 'vitest';

/** Bem formado de verdade: validador + nenhum caractere proibido + todo & é uma entidade. */
export function assertWellFormed(xml: string): void {
  expect(XMLValidator.validate(xml)).toBe(true);
  // eslint-disable-next-line no-control-regex
  expect(xml).not.toMatch(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f￾￿]/);
  expect(xml).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/);
  expect(xml).not.toMatch(/&(?!(amp|lt|gt|quot|apos);)/);
}
