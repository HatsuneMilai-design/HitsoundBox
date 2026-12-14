import { BUILTIN_SOURCES, type SampleOrigin } from './drumSources';

export function SampleCredits({ origin }: { origin?: SampleOrigin }) {
  const currentSource = origin?.kind === 'drum'
    ? BUILTIN_SOURCES.find(source => source.id === origin.packId)
    : null;

  return (
    <section className="workshop-sample-credits" aria-labelledby="sample-credits-title" data-testid="sample-credits">
      <h2 id="sample-credits-title">采样来源与授权</h2>
      <div>
        {BUILTIN_SOURCES.map(source => (
          <article key={source.id} data-source-id={source.id}>
            <h3>{source.name}</h3>
            <p>{source.author}</p>
            <p>
              <a href={source.website} target="_blank" rel="noreferrer">来源</a>
              <span> · </span>
              <a href={source.licenseUrl} target="_blank" rel="noreferrer">{source.license}</a>
              <span> · </span>
              <a href={source.localLicense} target="_blank" rel="noreferrer">许可全文</a>
            </p>
          </article>
        ))}
      </div>
      {origin?.kind === 'drum' && currentSource && (
        <p className="workshop-current-source" data-testid="workshop-current-source">
          当前素材：{currentSource.name}／{origin.file}
        </p>
      )}
      {origin?.kind === 'library' && (
        <p className="workshop-current-source">站内素材：{origin.name}；使用与再分发请遵守原授权。</p>
      )}
      <p>
        AVL采样改编与再分发须署名并按CC-BY-SA 3.0共享；Gogodze及新增乐器的原始采样为CC0，不代表用户后续创作自动改为CC0。
        <span> </span>
        <a href="/samples/drums/SOURCES.txt" download>鼓组来源说明</a>
        <span> · </span><a href="/samples/instruments/SOURCES.txt" download>乐器来源说明</a>
        <span> · </span><a href="/THIRD-PARTY-NOTICES.txt" target="_blank" rel="noreferrer">第三方开源许可</a>
      </p>
    </section>
  );
}
