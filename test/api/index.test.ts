describe('the package', () => {
  it('exports exactly the public runtime values', async () => {
    expect(Object.keys(await import('../../src/index.ts')).sort()).toEqual([
      'LiquidError',
      'LiquidLimitError',
      'LiquidRenderError',
      'LiquidSyntaxError',
      'compile',
      'render',
      'safe',
    ]);
  });
});
