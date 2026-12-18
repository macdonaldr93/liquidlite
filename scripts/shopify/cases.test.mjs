import { describe, expect, it } from 'vitest';
import { decodeValue, findDuplicateIds, parseCaseFile } from './cases.mjs';

describe('parseCaseFile()', () => {
  it('accepts a well-formed case file', () => {
    const text = JSON.stringify([
      { id: 'a.one', template: 'x', variables: { n: { $bigint: '1' } } },
      { id: 'a.two', template: 'y', escape: false, todo: 'filters' },
    ]);
    expect(parseCaseFile('a.json', text).map(({ id }) => id)).toEqual([
      'a.one',
      'a.two',
    ]);
  });

  it('names the file when it is empty or not JSON', () => {
    expect(() => parseCaseFile('a.json', '')).toThrow(/a\.json/);
  });

  it('rejects a file holding an object rather than an array', () => {
    expect(() => parseCaseFile('a.json', '{}')).toThrow(
      /a\.json.*array of cases/
    );
  });

  it('rejects a case without an id', () => {
    expect(() => parseCaseFile('a.json', '[{ "template": "x" }]')).toThrow(
      /a\.json case 0.*id/
    );
  });

  it('rejects a non-string template', () => {
    expect(() =>
      parseCaseFile('a.json', '[{ "id": "a.x", "template": 1 }]')
    ).toThrow(/a\.json case "a\.x".*template/);
  });

  it('rejects variables that are not a plain object', () => {
    expect(() =>
      parseCaseFile(
        'a.json',
        '[{ "id": "a.x", "template": "", "variables": [] }]'
      )
    ).toThrow(/a\.json case "a\.x".*variables/);
  });

  it('rejects optional fields of the wrong type and unknown fields', () => {
    expect(() =>
      parseCaseFile('a.json', '[{ "id": "a.x", "template": "", "todo": true }]')
    ).toThrow(/a\.json case "a\.x".*todo/);
    expect(() =>
      parseCaseFile('a.json', '[{ "id": "a.x", "template": "", "vars": {} }]')
    ).toThrow(/a\.json case "a\.x".*vars/);
  });

  it('rejects a bad tagged value in the variables', () => {
    const text =
      '[{ "id": "a.x", "template": "", "variables": { "n": { "$bigint": "1e3" } } }]';
    expect(() => parseCaseFile('a.json', text)).toThrow(
      /a\.json case "a\.x".*1e3/
    );
  });
});

describe('findDuplicateIds()', () => {
  it('names the id and both files', () => {
    const one = [{ id: 'x.same', template: '' }];
    expect(() => {
      findDuplicateIds([
        ['a.json', one],
        ['b.json', one],
      ]);
    }).toThrow(/x\.same.*a\.json.*b\.json/);
  });
});

describe('decodeValue()', () => {
  it('decodes tags anywhere in the value', () => {
    expect(
      decodeValue({
        list: [{ $bigint: '-12345678901234567890' }],
        price: { $float: '10.0' },
        plain: { name: 'x' },
      })
    ).toEqual({
      list: [-12345678901234567890n],
      price: 10,
      plain: { name: 'x' },
    });
  });

  it.each([
    [{ $bigint: '1.5' }, /1\.5/],
    [{ $bigint: '0x10' }, /0x10/],
    [{ $bigint: 12 }, /12/],
    [{ $float: '10' }, /"10"/],
    [{ $float: '1e3' }, /1e3/],
  ])('rejects the bad tag %o', (value, message) => {
    expect(() => decodeValue(value)).toThrow(message);
  });

  it('rejects a tag mixed with other keys', () => {
    expect(() => decodeValue({ $bigint: '1', other: 2 })).toThrow(/other/);
  });
});
