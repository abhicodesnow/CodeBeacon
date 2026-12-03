import { expect, test, type Page } from '@playwright/test';

/** Load a file through the toolbar's "Import File" input (also tests import). */
async function importFile(page: Page, name: string, contents: string) {
  await page.locator('input[type="file"]').setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(contents) });
}

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.monaco-editor')).toBeVisible({ timeout: 30_000 });
});

test.afterEach(async ({ page }) => {
  // No uncaught exceptions in the page during the test.
  expect((await page.pageErrors()).map((err) => err.message)).toEqual([]);
});

test('analyzes C++ and shows the report with inline diagnostics', async ({ page }) => {
  await importFile(
    page,
    'nested.cpp',
    [
      '#include <iostream>',
      'int main() {',
      '  int n; std::cin >> n;',
      '  int big = 1e18;',
      '  long long s = 0;',
      '  for (int i = 0; i < n; i++)',
      '    for (int j = 0; j < n; j++)',
      '      s += i * j;',
      '  std::cout << s + big << std::endl;',
      '}',
    ].join('\n')
  );
  await expect(page.getByLabel('Snippet title')).toHaveValue('nested.cpp');
  await expect(page.getByLabel('Language')).toHaveValue('cpp');

  await page.getByRole('button', { name: 'Run Diagnostics' }).click();
  await expect(page.getByText('Forensics Report Card')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('O(N^2)', { exact: true })).toBeVisible();
  await expect(page.getByText(/32-bit 'int' initialised with a value above INT_MAX/)).toBeVisible();
  await expect(page.locator('.squiggly-error').first()).toBeVisible();
  await expect(page.getByRole('cell', { name: 'main' })).toBeVisible();
});

test('runs Python in the sandbox with custom stdin', async ({ page }) => {
  await importFile(page, 'sum.py', 'print(sum(map(int, input().split())))\n');
  await expect(page.getByLabel('Language')).toHaveValue('py');

  await page.getByRole('button', { name: 'Open I/O Terminal' }).click();
  await page.getByLabel('Custom Input (stdin)').fill('1 2 3 4');
  await page.getByRole('button', { name: 'Run Code' }).click();

  await expect(page.getByTestId('exec-status')).toContainText('SUCCESS', { timeout: 30_000 });
  await expect(page.getByTestId('exec-output')).toHaveText('10\n');
});
