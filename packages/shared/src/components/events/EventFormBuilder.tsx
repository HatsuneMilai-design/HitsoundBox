import {
  AlignLeft,
  ArrowDown,
  ArrowUp,
  CheckSquare,
  CircleDot,
  Clock,
  Copy,
  FileText,
  Info,
  ListChecks,
  Music2,
  Plus,
  Sparkles,
  Trash2,
  Type,
  Users,
  X,
} from 'lucide-react';
import { AppSelect, HsbCheckbox, HsbSwitch } from '../ui';
import { HsbDateTimePicker } from '../ui/hsb-date-time-picker';
import {
  EVENT_FORM_BLOCK_META,
  EVENT_FORM_BLOCK_TYPES,
  EVENT_FORM_MAX_BLOCKS,
  EVENT_FORM_MAX_OPTIONS,
  createBeatmapReviewTemplate,
  createBlock,
  createEmptyFormSchema,
  createSignupFormTemplate,
  hasBeatmapBlock,
  type EventFormBlock,
  type EventFormBlockType,
  type EventFormSchema,
} from '../../lib/eventFormSchema';

export interface EventFormBuilderProps {
  mode: 'post-editor' | 'config-modal';
  enabled: boolean;
  onEnabledChange?: (enabled: boolean) => void;
  title: string;
  onTitleChange: (value: string) => void;
  description: string;
  onDescriptionChange: (value: string) => void;
  isOpen: boolean;
  onIsOpenChange: (value: boolean) => void;
  deadlineStr: string;
  onDeadlineStrChange: (value: string) => void;
  maxPerUser: number;
  onMaxPerUserChange: (value: number) => void;
  schema: EventFormSchema;
  onSchemaChange: (next: EventFormSchema) => void;
}

const BLOCK_ICONS: Record<EventFormBlockType, typeof Type> = {
  text_notice: FileText,
  info_card: Info,
  short_text: Type,
  long_text: AlignLeft,
  single_choice: CircleDot,
  multi_choice: ListChecks,
  checkbox_confirm: CheckSquare,
  beatmap: Music2,
};

function convertBlockType(block: EventFormBlock, nextType: EventFormBlockType): EventFormBlock {
  if (block.type === nextType) return block;
  const fresh = createBlock(nextType, block.id);
  const next: EventFormBlock = {
    ...fresh,
    title: block.title,
    description: block.description,
  };
  if ('required' in block && 'required' in next) {
    (next as { required: boolean }).required = block.required;
  }
  if (
    (block.type === 'single_choice' || block.type === 'multi_choice') &&
    (next.type === 'single_choice' || next.type === 'multi_choice')
  ) {
    next.options = [...block.options];
  }
  if (
    (block.type === 'short_text' || block.type === 'long_text') &&
    (next.type === 'short_text' || next.type === 'long_text')
  ) {
    next.placeholder = block.placeholder;
  }
  return next;
}

export default function EventFormBuilder({
  mode,
  enabled,
  onEnabledChange,
  title,
  onTitleChange,
  description,
  onDescriptionChange,
  isOpen,
  onIsOpenChange,
  deadlineStr,
  onDeadlineStrChange,
  maxPerUser,
  onMaxPerUserChange,
  schema,
  onSchemaChange,
}: EventFormBuilderProps) {
  const alreadyHasBeatmap = hasBeatmapBlock(schema);
  const canAddMore = schema.blocks.length < EVENT_FORM_MAX_BLOCKS;

  const updateBlock = (index: number, patch: (b: EventFormBlock) => EventFormBlock) => {
    const nextBlocks = schema.blocks.map((b, i) => (i === index ? patch(b) : b));
    onSchemaChange({ ...schema, blocks: nextBlocks });
  };

  const moveBlock = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= schema.blocks.length) return;
    const nextBlocks = [...schema.blocks];
    const [moved] = nextBlocks.splice(index, 1);
    nextBlocks.splice(target, 0, moved);
    onSchemaChange({ ...schema, blocks: nextBlocks });
  };

  const duplicateBlock = (index: number) => {
    if (!canAddMore) return;
    const source = schema.blocks[index];
    if (!source || source.type === 'beatmap') return;
    const fresh = createBlock(source.type);
    const cloned: EventFormBlock =
      'options' in source
        ? ({ ...source, id: fresh.id, options: [...source.options] } as EventFormBlock)
        : ({ ...source, id: fresh.id } as EventFormBlock);
    const nextBlocks = [...schema.blocks];
    nextBlocks.splice(index + 1, 0, cloned);
    onSchemaChange({ ...schema, blocks: nextBlocks });
  };

  const removeBlock = (index: number) => {
    onSchemaChange({ ...schema, blocks: schema.blocks.filter((_, i) => i !== index) });
  };

  const appendBlock = (type: EventFormBlockType) => {
    if (!canAddMore) return;
    if (type === 'beatmap' && alreadyHasBeatmap) return;
    const nextBlock = createBlock(type);
    onSchemaChange({
      ...schema,
      enableReview: type === 'beatmap' ? true : schema.enableReview,
      blocks: [...schema.blocks, nextBlock],
    });
  };

  const applyTemplate = (preset: 'empty' | 'beatmap' | 'signup') => {
    if (preset === 'beatmap') {
      onSchemaChange(createBeatmapReviewTemplate());
    } else if (preset === 'signup') {
      onSchemaChange(createSignupFormTemplate());
    } else {
      onSchemaChange(createEmptyFormSchema());
    }
    onEnabledChange?.(true);
  };

  if (mode === 'post-editor' && !enabled) {
    return (
      <div className="ef-fb-empty">
        <div className="ef-fb-empty-head">
          <Sparkles size={16} className="text-[#ff66ab]" />
          <div>
            <strong>交互表单 / 活动模块（可选）</strong>
            <span>当前为纯图文文章。需要收集报名、问卷或谱面投稿时，可自由拼装模块。</span>
          </div>
        </div>
        <div className="ef-fb-empty-actions">
          <button
            type="button"
            className="mq-btn mq-btn-primary text-xs py-1.5 px-3"
            onClick={() => applyTemplate('empty')}
          >
            <Plus size={14} />
            添加空白表单
          </button>
          <button
            type="button"
            className="mq-btn text-xs py-1.5 px-3"
            onClick={() => applyTemplate('beatmap')}
          >
            <Music2 size={14} />
            谱面审核投稿模板
          </button>
          <button
            type="button"
            className="mq-btn text-xs py-1.5 px-3"
            onClick={() => applyTemplate('signup')}
          >
            <Users size={14} />
            活动报名 / 问卷模板
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="ef-fb-root">
      {/* 顶部表单头卡片 */}
      <div className="ef-fb-header-card">
        <div className="ef-fb-accent-bar" />
        <div className="ef-fb-header-top">
          <span className="ef-fb-header-badge">
            <Sparkles size={12} />
            自定义交互表单
          </span>
          {mode === 'post-editor' && onEnabledChange && (
            <button
              type="button"
              className="ef-fb-remove-module-btn"
              onClick={() => onEnabledChange(false)}
            >
              <Trash2 size={12} />
              移除表单模块
            </button>
          )}
        </div>

        <label className="mq-field">
          <span>模块标题</span>
          <input
            type="text"
            className="mq-input ef-fb-title-input"
            maxLength={120}
            placeholder="留空默认使用文章标题"
            value={title}
            onChange={(e) => onTitleChange(e.target.value)}
          />
        </label>

        <label className="mq-field">
          <span>模块说明（选填）</span>
          <textarea
            className="mq-textarea"
            rows={2}
            maxLength={4000}
            placeholder="自由填写参与说明、规则提示或补充背景..."
            value={description}
            onChange={(e) => onDescriptionChange(e.target.value)}
          />
        </label>

        <div className="ef-fb-global-toggles">
          <label className="ef-fb-switch-item">
            <HsbSwitch checked={isOpen} onCheckedChange={onIsOpenChange} />
            <span>{isOpen ? '正在开放提交' : '已暂停接收提交'}</span>
          </label>
          <label className="ef-fb-switch-item">
            <HsbSwitch
              checked={schema.enableReview}
              onCheckedChange={(checked) => onSchemaChange({ ...schema, enableReview: checked })}
            />
            <span>启用三态审核与审核员面板</span>
          </label>
        </div>

        {/* 可自由加减的可选规则块：截止时间 / 提交上限 */}
        <div className="ef-fb-rules-area">
          {schema.hasDeadline && (
            <div className="ef-fb-rule-chip">
              <div className="ef-fb-rule-chip-head">
                <span className="flex items-center gap-1.5">
                  <Clock size={12} />
                  截止时间
                </span>
                <button
                  type="button"
                  className="ef-fb-chip-close"
                  aria-label="移除截止时间"
                  onClick={() => {
                    onDeadlineStrChange('');
                    onSchemaChange({ ...schema, hasDeadline: false });
                  }}
                >
                  <X size={12} />
                </button>
              </div>
              <HsbDateTimePicker
                value={deadlineStr}
                onChange={onDeadlineStrChange}
                ariaLabel="截止时间"
              />
            </div>
          )}

          {schema.hasLimit && (
            <div className="ef-fb-rule-chip">
              <div className="ef-fb-rule-chip-head">
                <span className="flex items-center gap-1.5">
                  <Users size={12} />
                  每人有效提交上限（1~10）
                </span>
                <button
                  type="button"
                  className="ef-fb-chip-close"
                  aria-label="移除提交上限"
                  onClick={() => onSchemaChange({ ...schema, hasLimit: false })}
                >
                  <X size={12} />
                </button>
              </div>
              <input
                type="number"
                min={1}
                max={10}
                className="mq-input"
                value={maxPerUser}
                onChange={(e) => onMaxPerUserChange(Number(e.target.value))}
              />
            </div>
          )}

          {(!schema.hasDeadline || !schema.hasLimit) && (
            <div className="ef-fb-rule-add-row">
              {!schema.hasDeadline && (
                <button
                  type="button"
                  className="ef-fb-add-pill"
                  onClick={() => onSchemaChange({ ...schema, hasDeadline: true })}
                >
                  <Plus size={12} />
                  添加截止时间
                </button>
              )}
              {!schema.hasLimit && (
                <>
                  <button
                    type="button"
                    className="ef-fb-add-pill"
                    onClick={() => onSchemaChange({ ...schema, hasLimit: true })}
                  >
                    <Plus size={12} />
                    添加每人提交上限
                  </button>
                  <span className="text-[11px] text-zinc-400 self-center">
                    （未启用时默认每人最多 10 次）
                  </span>
                </>
              )}
            </div>
          )}
        </div>
      </div>

      {/* 积木卡片列表 */}
      <div className="ef-fb-blocks">
        {schema.blocks.length === 0 && (
          <div className="ef-fb-blocks-empty">
            还没有添加任何内容块，点击下方按钮自由添加说明、信息卡、问题或谱面投稿块。
          </div>
        )}

        {schema.blocks.map((block, index) => {
          const Icon = BLOCK_ICONS[block.type];
          const isRequired = 'required' in block ? block.required : false;
          const canToggleRequired = 'required' in block;

          return (
            <div key={block.id} className="ef-fb-card">
              <div className="ef-fb-card-head">
                <div className="ef-fb-card-type">
                  <span className="ef-fb-card-index">{index + 1}</span>
                  <Icon size={14} className="text-[#ff66ab] shrink-0" />
                  <AppSelect
                    aria-label={`第 ${index + 1} 项类型`}
                    className="ef-fb-type-select"
                    value={block.type}
                    onChange={(e) => {
                      const nextType = e.target.value as EventFormBlockType;
                      if (nextType === 'beatmap' && block.type !== 'beatmap' && alreadyHasBeatmap) {
                        return;
                      }
                      updateBlock(index, (b) => convertBlockType(b, nextType));
                    }}
                  >
                    {EVENT_FORM_BLOCK_TYPES.map((t) => (
                      <option
                        key={t}
                        value={t}
                        disabled={t === 'beatmap' && block.type !== 'beatmap' && alreadyHasBeatmap}
                      >
                        {EVENT_FORM_BLOCK_META[t].label}
                      </option>
                    ))}
                  </AppSelect>
                </div>

                <div className="ef-fb-card-actions">
                  <button
                    type="button"
                    className="mq-icon-btn"
                    title="上移"
                    aria-label="上移"
                    disabled={index === 0}
                    onClick={() => moveBlock(index, -1)}
                  >
                    <ArrowUp size={13} />
                  </button>
                  <button
                    type="button"
                    className="mq-icon-btn"
                    title="下移"
                    aria-label="下移"
                    disabled={index === schema.blocks.length - 1}
                    onClick={() => moveBlock(index, 1)}
                  >
                    <ArrowDown size={13} />
                  </button>
                  {block.type !== 'beatmap' && (
                    <button
                      type="button"
                      className="mq-icon-btn"
                      title="复制此项"
                      aria-label="复制此项"
                      disabled={!canAddMore}
                      onClick={() => duplicateBlock(index)}
                    >
                      <Copy size={13} />
                    </button>
                  )}
                  <button
                    type="button"
                    className="mq-icon-btn ef-fb-delete-btn"
                    title="删除此项"
                    aria-label="删除此项"
                    onClick={() => removeBlock(index)}
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              </div>

              <div className="ef-fb-card-fields">
                {block.type === 'text_notice' ? (
                  <label className="mq-field">
                    <span>标题</span>
                    <input
                      type="text"
                      className="mq-input"
                      maxLength={120}
                      placeholder={EVENT_FORM_BLOCK_META[block.type].label}
                      value={block.title}
                      onChange={(e) =>
                        updateBlock(index, (b) => ({ ...b, title: e.target.value }))
                      }
                    />
                  </label>
                ) : (
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <label className="mq-field">
                      <span>标题</span>
                      <input
                        type="text"
                        className="mq-input"
                        maxLength={120}
                        placeholder={EVENT_FORM_BLOCK_META[block.type].label}
                        value={block.title}
                        onChange={(e) =>
                          updateBlock(index, (b) => ({ ...b, title: e.target.value }))
                        }
                      />
                    </label>
                    <label className="mq-field">
                      <span>说明（选填）</span>
                      <input
                        type="text"
                        className="mq-input"
                        maxLength={2000}
                        placeholder="补充提示或填写要求"
                        value={block.description}
                        onChange={(e) =>
                          updateBlock(index, (b) => ({ ...b, description: e.target.value }))
                        }
                      />
                    </label>
                  </div>
                )}

                {block.type === 'text_notice' && (
                  <label className="mq-field">
                    <span>正文内容</span>
                    <textarea
                      className="mq-textarea"
                      rows={3}
                      maxLength={4000}
                      placeholder="输入展示给用户的多行说明..."
                      value={block.description}
                      onChange={(e) =>
                        updateBlock(index, (b) => ({ ...b, description: e.target.value }))
                      }
                    />
                  </label>
                )}

                {block.type === 'info_card' && (
                  <div className="space-y-2">
                    <label className="mq-field">
                      <span>展示内容</span>
                      <input
                        type="text"
                        className="mq-input"
                        maxLength={1000}
                        placeholder="任意需要展示的内容（如号段、链接、口令、地点等）"
                        value={block.content}
                        onChange={(e) =>
                          updateBlock(index, (b) =>
                            b.type === 'info_card' ? { ...b, content: e.target.value } : b,
                          )
                        }
                      />
                    </label>
                    <label className="flex cursor-pointer items-center gap-2 text-xs text-zinc-200 select-none">
                      <HsbCheckbox
                        checked={block.copyable}
                        onCheckedChange={(checked) =>
                          updateBlock(index, (b) =>
                            b.type === 'info_card' ? { ...b, copyable: Boolean(checked) } : b,
                          )
                        }
                      />
                      <span>提供一键复制按钮</span>
                    </label>
                  </div>
                )}

                {(block.type === 'short_text' || block.type === 'long_text') && (
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                    <label className="mq-field sm:col-span-2">
                      <span>输入占位提示（选填）</span>
                      <input
                        type="text"
                        className="mq-input"
                        maxLength={200}
                        placeholder="例如：请输入你的联系信息"
                        value={block.placeholder}
                        onChange={(e) =>
                          updateBlock(index, (b) =>
                            b.type === 'short_text' || b.type === 'long_text'
                              ? { ...b, placeholder: e.target.value }
                              : b,
                          )
                        }
                      />
                    </label>
                    <label className="mq-field">
                      <span>字数上限</span>
                      <input
                        type="number"
                        min={1}
                        max={block.type === 'short_text' ? 500 : 4000}
                        className="mq-input"
                        value={block.maxLength}
                        onChange={(e) =>
                          updateBlock(index, (b) =>
                            b.type === 'short_text' || b.type === 'long_text'
                              ? { ...b, maxLength: Number(e.target.value) || 200 }
                              : b,
                          )
                        }
                      />
                    </label>
                  </div>
                )}

                {(block.type === 'single_choice' || block.type === 'multi_choice') && (
                  <div className="ef-fb-options">
                    {block.options.map((opt, optIndex) => (
                      <div key={optIndex} className="ef-fb-option-row">
                        <span className="ef-fb-option-dot" aria-hidden="true">
                          {block.type === 'single_choice' ? '○' : '□'}
                        </span>
                        <input
                          type="text"
                          className="mq-input flex-1"
                          maxLength={120}
                          placeholder={`选项 ${optIndex + 1}`}
                          value={opt}
                          onChange={(e) =>
                            updateBlock(index, (b) => {
                              if (b.type !== 'single_choice' && b.type !== 'multi_choice') return b;
                              const options = b.options.map((o, i) =>
                                i === optIndex ? e.target.value : o,
                              );
                              return { ...b, options };
                            })
                          }
                        />
                        <button
                          type="button"
                          className="mq-icon-btn"
                          aria-label="删除选项"
                          disabled={block.options.length <= 1}
                          onClick={() =>
                            updateBlock(index, (b) => {
                              if (b.type !== 'single_choice' && b.type !== 'multi_choice') return b;
                              return {
                                ...b,
                                options: b.options.filter((_, i) => i !== optIndex),
                              };
                            })
                          }
                        >
                          <X size={13} />
                        </button>
                      </div>
                    ))}
                    {block.options.length < EVENT_FORM_MAX_OPTIONS && (
                      <button
                        type="button"
                        className="ef-fb-add-pill"
                        onClick={() =>
                          updateBlock(index, (b) => {
                            if (b.type !== 'single_choice' && b.type !== 'multi_choice') return b;
                            return { ...b, options: [...b.options, `选项 ${b.options.length + 1}`] };
                          })
                        }
                      >
                        <Plus size={12} />
                        添加选项
                      </button>
                    )}
                  </div>
                )}

                {block.type === 'checkbox_confirm' && (
                  <label className="mq-field">
                    <span>勾选框文案</span>
                    <input
                      type="text"
                      className="mq-input"
                      maxLength={200}
                      placeholder="例如：我已阅读并同意上述说明"
                      value={block.checkLabel}
                      onChange={(e) =>
                        updateBlock(index, (b) =>
                          b.type === 'checkbox_confirm'
                            ? { ...b, checkLabel: e.target.value }
                            : b,
                        )
                      }
                    />
                  </label>
                )}

                {block.type === 'beatmap' && (
                  <div className="flex flex-wrap items-center gap-4 pt-1">
                    <label className="flex cursor-pointer items-center gap-2 text-xs text-zinc-200 select-none">
                      <HsbCheckbox
                        checked={block.allowLink}
                        onCheckedChange={(checked) =>
                          updateBlock(index, (b) => {
                            if (b.type !== 'beatmap') return b;
                            const next = Boolean(checked);
                            return next || b.allowOsz ? { ...b, allowLink: next } : b;
                          })
                        }
                      />
                      <span>允许 osu! 谱面链接</span>
                    </label>
                    <label className="flex cursor-pointer items-center gap-2 text-xs text-zinc-200 select-none">
                      <HsbCheckbox
                        checked={block.allowOsz}
                        onCheckedChange={(checked) =>
                          updateBlock(index, (b) => {
                            if (b.type !== 'beatmap') return b;
                            const next = Boolean(checked);
                            return next || b.allowLink ? { ...b, allowOsz: next } : b;
                          })
                        }
                      />
                      <span>允许上传 .osz 压缩包</span>
                    </label>
                  </div>
                )}
              </div>

              {canToggleRequired && (
                <div className="ef-fb-card-foot">
                  <label className="ef-fb-switch-item">
                    <HsbSwitch
                      checked={isRequired}
                      onCheckedChange={(checked) =>
                        updateBlock(index, (b) =>
                          'required' in b ? ({ ...b, required: checked } as EventFormBlock) : b,
                        )
                      }
                    />
                    <span>必填</span>
                  </label>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* 底部添加积木栏 */}
      <div className="ef-fb-add-bar">
        <span className="ef-fb-add-bar-label">
          <Plus size={13} />
          添加模块
        </span>
        <div className="ef-fb-add-buttons">
          {EVENT_FORM_BLOCK_TYPES.map((type) => {
            const Icon = BLOCK_ICONS[type];
            const disabled = !canAddMore || (type === 'beatmap' && alreadyHasBeatmap);
            return (
              <button
                key={type}
                type="button"
                className="ef-fb-add-btn"
                disabled={disabled}
                title={
                  type === 'beatmap' && alreadyHasBeatmap
                    ? '每个表单最多添加一个谱面投稿块'
                    : EVENT_FORM_BLOCK_META[type].description
                }
                onClick={() => appendBlock(type)}
              >
                <Icon size={13} />
                {EVENT_FORM_BLOCK_META[type].label}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
