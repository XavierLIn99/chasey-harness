// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { resolveToolRelease, isAllowedArtifactUrl } from '../task-server/tool-release-sources';

const official = (text: string) => vi.fn<typeof fetch>().mockResolvedValue(new Response(text));
const opts = (text: string) => ({ platform: 'darwin', arch: 'arm64', fetcher: official(text) });
const wheelName = 'six-1.17.0-py2.py3-none-any.whl';
const wheelUrl = 'https://files.pythonhosted.org/packages/b7/ce/149a00dd41f10bc29e5921b496af8b574d8413afcd5e30dfa0ed46c2cc5e/' + wheelName;
const wheel = {
  filename: wheelName, url: wheelUrl, size: 11050, digests: { sha256: 'a'.repeat(64) },
  packagetype: 'bdist_wheel', yanked: false, requires_python: '>=2.7, !=3.0.*',
};
const info = { name: 'six', version: '1.17.0', yanked: false };
const hash = 'd'.repeat(64);

describe('verified tool releases', () => {
  const html = '<h1>Latest development versions</h1><li><a href="/vesta/archives/testing/VESTA.dmg">VESTA.dmg</a> (ver. 3.90.9a, 2026) Universal binary on Intel and Apple Silicon</li>' +
    '<h1>Latest stable versions</h1><li><a href="/vesta/archives/3.5.8/VESTA.dmg">VESTA.dmg</a> (ver. 3.5.8, 2022) Intel CPUs</li>';
  it('keeps the VESTA stable and opt-in development channels distinct on Apple Silicon', async () => {
    const stable = await resolveToolRelease('vesta', undefined, opts(html));
    expect(stable.version).toBe('3.5.8'); expect(stable.artifact).toBeUndefined(); expect(stable.note).toContain('Intel');
    const dev = await resolveToolRelease('vesta', undefined, { ...opts(html), channel: 'development' });
    expect(dev.version).toBe('3.90.9a'); expect(dev.artifact?.url).toMatch(/\/testing\/VESTA.dmg$/);
    const intel = await resolveToolRelease('vesta', undefined, { ...opts(html), arch: 'x64' });
    expect(intel.artifact?.url).toMatch(/\/3\.5\.8\/VESTA.dmg$/);
  });
  it('chooses only the selected OVITO Basic architecture, release and publisher', async () => {
    const file = 'ovito-basic-3.14.1-macos-arm64.dmg';
    const html = 'Latest release: OVITO 3.14.1 (March)' +
      '<a href="/download/master/ovito-basic-3.14.1-macos-x86_64.dmg">Intel</a>' +
      '<a href="https://example.org/download/master/' + file + '">External</a>' +
      '<a href="/download/master/' + file + '">Official</a>';
    expect((await resolveToolRelease('ovito', undefined, opts(html))).artifact?.url).toBe('https://www.ovito.org/download/master/' + file);
  });
  it('uses the Python.org macOS universal2 installer for the reported stable version', async () => {
    const html = '<b>Latest Python 3 Release - Python 3.14.1</b><a href="/ftp/python/3.14.1/python-3.14.1-macos11.pkg">Installer</a>';
    expect((await resolveToolRelease('python', undefined, opts(html))).artifact?.fileName).toBe('python-3.14.1-macos11.pkg');
    expect((await resolveToolRelease('python', undefined, {...opts(html), platform:'linux'})).artifact).toBeUndefined();
  });
  it('requires matching PyPI project, wheel identity, yanking status and hash', async () => {
    const payload = (entry: typeof wheel, overrides = {}) => JSON.stringify({ info: { ...info, ...overrides }, urls: [entry] });
    const six = await resolveToolRelease('pypi', 'SIX', opts(payload(wheel)));
    expect(six).toMatchObject({ version:'1.17.0', artifact:{ fileName:wheelName, url:wheelUrl, sha256:wheel.digests.sha256, bytes:11050 } });
    expect(six.note).toContain('>=2.7'); expect(six.note).toContain('本次未核对目标解释器');
    for (const bad of [payload({...wheel,yanked:true}),payload({...wheel,filename:'another.whl'}),payload({...wheel,digests:{sha256:'x'}}),
      payload({...wheel,url:wheelUrl.replace('files.pythonhosted.org', 'other.example')}),payload(wheel,{name:'other'}),payload(wheel,{yanked:true})])
      expect((await resolveToolRelease('pypi', 'six', opts(bad))).artifact).toBeUndefined();
  });
  it('separates the Conda version from the matching Miniforge build and pins the digest', async () => {
    const name = 'Miniforge3-26.1.0-2-MacOSX-arm64.pkg';
    const url = 'https://github.com/conda-forge/miniforge/releases/download/26.1.0-2/' + name;
    const releases: Record<string, unknown> = {
      'https://api.github.com/repos/conda/conda/releases/latest': {draft:false, prerelease:false, tag_name:'26.2.1',assets:[]},
      'https://api.github.com/repos/conda-forge/miniforge/releases/latest': {
        draft:false, prerelease:false, tag_name:'26.1.0-2', assets:[{name,browser_download_url:url,size:123456,digest:'sha256:'+hash}],
      },
    };
    const fetcher = vi.fn<typeof fetch>(async endpoint => new Response(JSON.stringify(releases[String(endpoint)])));
    const result = await resolveToolRelease('conda',undefined,{platform:'darwin',arch:'arm64',fetcher});
    expect(result).toMatchObject({version:'26.2.1',artifact:{ label:'Miniforge 26.1.0-2', fileName:name, url, sha256:hash }});
    expect(isAllowedArtifactUrl('conda',new URL('https://release-assets.githubusercontent.com/github-production-release-asset/221584272/aabbccdd-1234?sig=x'),new URL(url))).toBe(true);
    expect(isAllowedArtifactUrl('conda',new URL('https://release-assets.githubusercontent.com/github-production-release-asset/111/aabbccdd-1234?sig=x'),new URL(url))).toBe(false);
  });
  it('keeps a trusted landing page when a publisher is unreachable and rejects local package identifiers', async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValue(Error('Offline'));
    expect(await resolveToolRelease('vesta', undefined, {fetcher})).toMatchObject({page:'https://www.jp-minerals.org/vesta/en/download.html',note:expect.stringContaining('暂时无法核实')});
    fetcher.mockClear();
    expect((await resolveToolRelease('pypi','/local/project',{fetcher})).artifact).toBeUndefined();
    expect((await resolveToolRelease('other',undefined,{fetcher})).page).toBeUndefined();
    expect(fetcher).not.toHaveBeenCalled();
  });
});
