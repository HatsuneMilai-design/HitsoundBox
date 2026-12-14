import { createRequire } from 'node:module';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
const require = createRequire(import.meta.url);
const { resolveRelayEnvPath } = require('../cloud/relay/config-path.cjs') as {resolveRelayEnvPath:(env:Record<string,string|undefined>)=>string};
describe('中继凭据外置配置',()=>{
  it('默认位于账号 LocalAppData，完整项目副本不携带运行凭据',()=>{
    expect(resolveRelayEnvPath({LOCALAPPDATA:'C:\\Users\\tester\\AppData\\Local'}))
      .toBe(path.join('C:\\Users\\tester\\AppData\\Local','osu-sound-library','relay','relay.env'));
  });
  it('显式配置必须为项目目录外的绝对路径',()=>{
    expect(resolveRelayEnvPath({OSL_RELAY_ENV_FILE:'C:\\secure\\relay.env'})).toBe('C:\\secure\\relay.env');
    expect(()=>resolveRelayEnvPath({OSL_RELAY_ENV_FILE:'relative.env'})).toThrow('绝对路径');
    expect(()=>resolveRelayEnvPath({OSL_RELAY_ENV_FILE:path.resolve('cloud/relay/relay.env')})).toThrow('项目目录外');
  });
});
