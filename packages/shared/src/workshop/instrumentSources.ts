const cc0 = { license: 'CC0-1.0', licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/' } as const;
export const INSTRUMENT_SOURCES = [
  { id: 'upright-kw', name: 'KW 立式钢琴', author: 'Gonzalo / Roberto / FreePats', ...cc0, localLicense: '/samples/instruments/upright-kw-license.txt', website: 'https://freepats.zenvoid.org/Piano/acoustic-grand-piano.html', count: 66, description: 'Kawai 立式钢琴，强奏与弱奏原始采样' },
  { id: 'classical-guitar', name: '西班牙古典吉他', author: 'Roberto / FreePats', ...cc0, localLicense: '/samples/instruments/classical-guitar-license.txt', website: 'https://freepats.zenvoid.org/Guitar/acoustic-guitar.html', count: 48, description: '尼龙弦古典吉他逐音拨奏' },
  { id: 'black-green-guitars', name: 'Black And Green 电吉他', author: 'Brian Wood / Karoryfer Samples', ...cc0, localLicense: '/samples/instruments/black-green-guitars-license.txt', website: 'https://shop.karoryfer.com/pages/free-black-and-green-guitars', count: 1584, description: '两把空心电吉他，拨弦、短音、击弦与反馈' },
  { id: 'vsco-violin', name: 'VSCO 小提琴', author: 'Sam Gossner / Versilian Studios', ...cc0, localLicense: '/samples/instruments/vsco-violin-license.txt', website: 'https://github.com/sgossner/VSCO-2-CE', count: 292, description: '独奏与小提琴组，长弓、拨奏、跳弓和震音' },
] as const;
export type InstrumentPackId = typeof INSTRUMENT_SOURCES[number]['id'];
