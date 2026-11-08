import { describe, expect, it, vi } from 'vitest';

describe('options required-element guard', () => {
  it('bails out of initialization when a required element is missing', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    // Importing the entry module runs main(); an empty DOM must log and return,
    // not throw on a null addEventListener.
    const { REQUIRED_ELEMENT_IDS, findMissingRequiredElements } = await import('./options.js');
    expect(errorSpy).toHaveBeenCalledWith('Required UI elements not found. Aborting initialization.');
    errorSpy.mockRestore();

    const missingId = 'tier-select';
    document.body.innerHTML = REQUIRED_ELEMENT_IDS
      .filter((id) => id !== missingId)
      .map((id) => `<div id="${id}"></div>`)
      .join('');
    expect(findMissingRequiredElements()).toEqual([missingId]);
  });
});
