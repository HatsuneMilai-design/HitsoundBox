import { Fragment, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { ExternalLink, PlaySquare, X, ZoomIn } from 'lucide-react';
import { parseEventMarkdown, type InlineNode, type MarkdownBlock } from '../../lib/eventMarkdown';
import './EventMarkdownBody.css';

interface EventMarkdownBodyProps {
  content: string;
  emptyPlaceholder?: string;
  onTimestampClick?: (timeMs: number, raw: string) => void;
}

function renderInlineNodes(
  nodes: InlineNode[],
  onZoomImage: (src: string, alt: string) => void,
  onTimestampClick?: (timeMs: number, raw: string) => void,
  keyPrefix = 'in',
) {
  return nodes.map((node, i) => {
    const key = `${keyPrefix}-${i}`;
    switch (node.type) {
      case 'text':
        return (
          <Fragment key={key}>
            {node.text.split('\n').map((part, lineIdx) => (
              <Fragment key={`${key}-l-${lineIdx}`}>
                {lineIdx > 0 && <br />}
                {part}
              </Fragment>
            ))}
          </Fragment>
        );
      case 'strong':
        return <strong key={key}>{renderInlineNodes(node.children, onZoomImage, onTimestampClick, key)}</strong>;
      case 'em':
        return <em key={key}>{renderInlineNodes(node.children, onZoomImage, onTimestampClick, key)}</em>;
      case 'code':
        return (
          <code key={key} className="ef-md-inline-code">
            {node.text}
          </code>
        );
      case 'link': {
        const isExternal = /^https?:\/\//i.test(node.href);
        return (
          <a
            key={key}
            href={node.href}
            className="ef-md-link"
            target={isExternal ? '_blank' : undefined}
            rel={isExternal ? 'noopener noreferrer' : undefined}
          >
            {node.label}
          </a>
        );
      }
      case 'image':
        return (
          <button
            key={key}
            type="button"
            className="ef-md-inline-img-btn"
            onClick={() => onZoomImage(node.src, node.alt)}
            title="点击查看大图"
          >
            <img src={node.src} alt={node.alt || '文章插图'} loading="lazy" className="ef-md-inline-img" />
          </button>
        );
      case 'timestamp':
        return onTimestampClick ? (
          <button
            key={key}
            type="button"
            className="ef-md-timestamp"
            onClick={(e) => {
              e.stopPropagation();
              onTimestampClick(node.timeMs, node.raw);
            }}
            title={`跳转到 ${node.raw}`}
          >
            {node.raw}
          </button>
        ) : (
          <span key={key} className="ef-md-timestamp is-static">
            {node.raw}
          </span>
        );
      default:
        return null;
    }
  });
}

function renderBlock(
  block: MarkdownBlock,
  index: number,
  onZoomImage: (src: string, alt: string) => void,
  onTimestampClick?: (timeMs: number, raw: string) => void,
) {
  const key = `blk-${index}`;
  switch (block.type) {
    case 'heading': {
      const children = renderInlineNodes(block.children, onZoomImage, onTimestampClick, key);
      if (block.level === 1) return <h2 key={key} className="ef-md-h1">{children}</h2>;
      if (block.level === 2) return <h3 key={key} className="ef-md-h2">{children}</h3>;
      return <h4 key={key} className="ef-md-h3">{children}</h4>;
    }
    case 'paragraph':
      return <p key={key} className="ef-md-p">{renderInlineNodes(block.children, onZoomImage, onTimestampClick, key)}</p>;
    case 'blockquote':
      return (
        <blockquote key={key} className="ef-md-quote">
          {block.lines.map((line, i) => (
            <p key={`${key}-q-${i}`}>{renderInlineNodes(line, onZoomImage, onTimestampClick, `${key}-q-${i}`)}</p>
          ))}
        </blockquote>
      );
    case 'list': {
      const Tag = block.ordered ? 'ol' : 'ul';
      return (
        <Tag key={key} className={block.ordered ? 'ef-md-ol' : 'ef-md-ul'}>
          {block.items.map((item, i) => (
            <li key={`${key}-li-${i}`}>{renderInlineNodes(item, onZoomImage, onTimestampClick, `${key}-li-${i}`)}</li>
          ))}
        </Tag>
      );
    }
    case 'code':
      return (
        <pre key={key} className="ef-md-pre">
          {block.lang && <span className="ef-md-code-lang">{block.lang}</span>}
          <code>{block.code}</code>
        </pre>
      );
    case 'hr':
      return <hr key={key} className="ef-md-hr" />;
    case 'image':
      return (
        <figure key={key} className="ef-md-figure">
          <button
            type="button"
            className="ef-md-img-frame"
            onClick={() => onZoomImage(block.src, block.alt)}
            aria-label={block.alt ? `查看大图：${block.alt}` : '查看大图'}
          >
            <img src={block.src} alt={block.alt || '文章插图'} loading="lazy" />
            <span className="ef-md-img-zoom-badge" aria-hidden="true">
              <ZoomIn size={14} />
              查看大图
            </span>
          </button>
          {block.alt && <figcaption className="ef-md-caption">{block.alt}</figcaption>}
        </figure>
      );
    case 'video':
      return (
        <figure key={key} className="ef-md-video">
          <div className="ef-md-video-head">
            <span className="ef-md-video-provider">
              <PlaySquare size={14} />
              {block.embed.provider === 'bilibili' ? '哔哩哔哩视频' : 'YouTube 视频'}
            </span>
            <a
              href={block.embed.sourceUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="ef-md-video-ext"
            >
              原站打开
              <ExternalLink size={12} />
            </a>
          </div>
          <div className="ef-md-video-ratio">
            <iframe
              src={block.embed.embedUrl}
              title={block.embed.label}
              loading="lazy"
              referrerPolicy="strict-origin-when-cross-origin"
              allow="fullscreen; picture-in-picture"
              sandbox="allow-scripts allow-same-origin allow-popups allow-presentation"
              allowFullScreen
            />
          </div>
        </figure>
      );
    default:
      return null;
  }
}

export default function EventMarkdownBody({ content, emptyPlaceholder, onTimestampClick }: EventMarkdownBodyProps) {
  const blocks = useMemo(() => parseEventMarkdown(content), [content]);
  const [lightbox, setLightbox] = useState<{ src: string; alt: string } | null>(null);

  useEffect(() => {
    if (!lightbox) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        setLightbox(null);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [lightbox]);

  if (blocks.length === 0) {
    return emptyPlaceholder ? <p className="ef-md-empty">{emptyPlaceholder}</p> : null;
  }

  return (
    <>
      <div className="ef-md-body">
        {blocks.map((block, index) =>
          renderBlock(block, index, (src, alt) => setLightbox({ src, alt }), onTimestampClick),
        )}
      </div>

      {lightbox &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className="ef-lightbox"
            role="dialog"
            aria-modal="true"
            aria-label="图片预览"
            data-editor-modal="true"
            onClick={() => setLightbox(null)}
          >
            <button
              type="button"
              className="ef-lightbox-close"
              onClick={() => setLightbox(null)}
              aria-label="关闭预览"
            >
              <X size={18} />
            </button>
            <div className="ef-lightbox-stage" onClick={(e) => e.stopPropagation()}>
              <img src={lightbox.src} alt={lightbox.alt || '文章插图'} />
              {lightbox.alt && <p className="ef-lightbox-caption">{lightbox.alt}</p>}
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
