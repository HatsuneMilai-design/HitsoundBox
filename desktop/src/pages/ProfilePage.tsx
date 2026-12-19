import { confirmDialog } from '@/components/ui';
import { useDeviceAdaptation } from '@/lib/useDeviceAdaptation';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useStore } from '@/store';
import TopBar from '@/components/TopBar';
import { LibraryCard } from '@/components/LibraryCard';
import { UploadLibraryButton } from '@/components/UploadLibraryButton';
import { Avatar, AvatarImage, AvatarFallback } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { patchBioApi, deleteLibraryApi, patchLibraryApi, invalidateLibraryMutation } from '@/lib/api';
import { BeatmapCard, AddRecommendationRow } from '@/components/BeatmapCard';
import type { AddRecommendationInput } from '@/lib/api';
import VersionsDialog from '@/components/VersionsDialog';
import LibraryFilesDialog from '@/components/LibraryFilesDialog';
import type { CommunityLibrary } from '@/types';
import { Download, ExternalLink, Files, FolderOpen, History, Loader2, LogIn, ImagePlus, Music2, Pencil, Trash2, Save } from 'lucide-react';
import { isNativeUserSoundDownloadAvailable, startUserSoundDownload, useUserSoundDownload } from '@/lib/userSoundDownload';
import { loginUrlFor } from '@/lib/route';
import { getDesktopBridge, postDesktopMessage } from '@/lib/desktopBridge';
import { usePageReady } from '@/lib/pageTransition';
import { safeHttpUrl } from '@/lib/safeUrl';
import { formatAccuracy } from '@/lib/formatAccuracy';
import { FavoriteSounds, FavoriteBeatmaps } from '@/components/ProfileFavorites';
import { ProfileBeatmaps } from '@/components/ProfileBeatmaps';
import { ModQueueProfileCard } from '@/components/ModQueueProfileCard';
import { useMyFavorites } from '@/lib/useMyFavorites';
import { useActivePageRefresh } from '@/lib/siteEvents';
import './ProfilePage.css';

export default function ProfilePage() {
  const adaptDevice = useDeviceAdaptation();
  const favorites = useMyFavorites();
  const user = useStore((s) => s.user);
  const fetchMe = useStore((s) => s.fetchMe);
  const myLibraries = useStore((s) => s.myLibraries);
  const myLibrariesTotal = useStore((s) => s.myLibrariesTotal);
  const fetchMine = useStore((s) => s.fetchMine);
  const navigateLibrary = useStore((s) => s.navigateLibrary);
  const recommendations = useStore((s) => s.recommendations);
  const recommendationsTotal = useStore((s) => s.recommendationsTotal);
  const recommendationsStatus = useStore((s) => s.recommendationsStatus) ?? 'idle';
  const fetchRecommendations = useStore((s) => s.fetchRecommendations);
  const view = useStore((s) => s.view);
  const viewUserId = useStore((s) => s.viewUserId);
  const isProfileActive = view === 'profile' || (view === 'user' && Boolean(user && viewUserId === user.osu_id));
  const addRecommendation = useStore((s) => s.addRecommendation);
  const deleteRecommendation = useStore((s) => s.deleteRecommendation);
  const updateRecommendationComment = useStore((s) => s.updateRecommendationComment);

  const userBioKey = user ? `${user.id}:${user.bio ?? ''}` : '';
  const [bioState, setBioState] = useState({ key: userBioKey, value: user?.bio ?? '' });
  if (bioState.key !== userBioKey) {
    setBioState({ key: userBioKey, value: user?.bio ?? '' });
  }
  const bio = bioState.value;
  const setBio = (value: string) => setBioState({ key: userBioKey, value });
  const [savingBio, setSavingBio] = useState(false);
  const uploadingCover = useRef(false);
  const coverRef = useRef<HTMLInputElement | null>(null);
  const [coverTarget, setCoverTarget] = useState<number | null>(null);
  // Phase G: 编辑信息与版本管理
  const [editTarget, setEditTarget] = useState<CommunityLibrary | null>(null);
  const [editName, setEditName] = useState('');
  const [editTags, setEditTags] = useState('');
  const [editVisibility, setEditVisibility] = useState<'public' | 'private'>('public');
  const [savingEdit, setSavingEdit] = useState(false);
  const [versionsTarget, setVersionsTarget] = useState<CommunityLibrary | null>(null);
  const [filesTarget, setFilesTarget] = useState<CommunityLibrary | null>(null);
  const downloadState = useUserSoundDownload();
  const isDownloadingMine =
    downloadState.phase === 'preparing' ||
    downloadState.phase === 'downloading' ||
    downloadState.phase === 'packaging';

  const openEdit = (lib: CommunityLibrary) => {
    setEditName(lib.library_name);
    setEditTags(lib.tags ?? '');
    setEditVisibility(lib.visibility === 'private' ? 'private' : 'public');
    setEditTarget(lib);
  };

  const saveEdit = async () => {
    if (!editTarget) return;
    setSavingEdit(true);
    try {
      await patchLibraryApi(editTarget.id, {
        name: editName.trim(),
        tags: editTags.trim(),
        visibility: editVisibility,
      });
      toast.success('音效库信息已更新');
      setEditTarget(null);
      void fetchMine();
    } catch (e) {
      toast.error(`保存失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setSavingEdit(false);
    }
  };

  // 跳转加载动画：登录状态查完；登录了再等自己的库列表
  const meChecked = useStore((s) => s.meChecked);
  const [loadedUserId, setLoadedUserId] = useState<number | null>(null);
  const userId = user?.id;
  const mineLoaded = loadedUserId === userId;
  usePageReady(meChecked && (!user || mineLoaded));

  useEffect(() => {
    if (userId === undefined) return;
    let active = true;
    void fetchMine()
      .catch(() => { if (active) toast.error('音效库加载失败'); })
      .finally(() => { if (active) setLoadedUserId(userId); });
    void fetchRecommendations(userId);
    return () => { active = false; };
  }, [userId, fetchMine, fetchRecommendations]);

  useEffect(() => {
    if (isProfileActive && user && recommendationsStatus === 'idle') {
      void fetchRecommendations(user.id);
    }
  }, [isProfileActive, user, recommendationsStatus, fetchRecommendations]);

  useActivePageRefresh({
    active: isProfileActive,
    enabled: Boolean(user),
    backgroundRefresh: true,
    scopes: ['libraries', 'library_files', 'follows'],
    onRefresh: async () => {
      await Promise.all([fetchMine(), fetchMe()]);
    },
  });
  useActivePageRefresh({
    active: isProfileActive,
    enabled: Boolean(user),
    backgroundRefresh: true,
    scopes: ['recommendations'],
    onRefresh: async () => {
      if (user) await fetchRecommendations(user.id, { silent: true });
    },
  });
  useActivePageRefresh({
    active: isProfileActive,
    enabled: Boolean(user),
    backgroundRefresh: true,
    scopes: ['favorites'],
    onRefresh: () => favorites.refresh({ silent: true }),
  });

  const addRec = async (input: AddRecommendationInput) => {
    try {
      const r = await addRecommendation(input);
      toast.success(
        r.title && r.artist ? `已推荐 ${r.artist} - ${r.title}` : '已推荐（部分信息稍后可用）',
      );
      if (user) void fetchRecommendations(user.id);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '添加失败');
      throw e;
    }
  };

  const editRecComment = async (id: number, comment: string | null) => {
    try {
      await updateRecommendationComment(id, comment);
      toast.success(comment ? '推荐语已保存' : '推荐语已删除');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '保存失败');
      throw e;
    }
  };

  const removeRec = async (id: number) => {
    if (!await confirmDialog({ tone: 'danger', description: '确定删除这条推荐？' })) return;
    try {
      await deleteRecommendation(id);
      toast.success('已删除');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '删除失败');
    }
  };

  if (!user) {
    return (
      <div className="profile-page" data-touch={adaptDevice || undefined}>
        <TopBar />
        <div className="profile-login">
          <p className="text-sm text-zinc-400">登录后查看个人主页</p>
          <button
            onClick={() => {
              if (getDesktopBridge()) {
                postDesktopMessage({ type: 'login' });
                return;
              }
              window.location.href = loginUrlFor(window.location.pathname + window.location.search); // 登录后回到当前页面
            }}
            className="profile-primary-action"
          >
            <LogIn size={15} />
            使用 osu! 登录
          </button>
        </div>
      </div>
    );
  }

  const saveBio = async () => {
    setSavingBio(true);
    try {
      await patchBioApi(bio);
      await fetchMe();
      toast.success('简介已保存');
    } catch (e) {
      toast.error(`保存失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setSavingBio(false);
    }
  };

  const uploadCover = async (libId: number, f: File | null) => {
    if (!f || uploadingCover.current) return;
    const url = `/api/libraries/${libId}/cover`;
    const fd = new FormData();
    fd.append('cover', f);
    uploadingCover.current = true;
    try {
      invalidateLibraryMutation(url);
      const r = await fetch(url, {
        method: 'POST',
        body: fd,
        credentials: 'same-origin',
      });
      if (r.ok) {
        invalidateLibraryMutation(url);
        toast.success('封面已更新');
        void fetchMine().catch(() => toast.error('音效库刷新失败'));
      } else {
        const d = await r.json().catch(() => null);
        toast.error(d?.error ?? d?.reason ?? '封面上传失败');
      }
    } catch (e) {
      toast.error(`封面上传失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      uploadingCover.current = false;
    }
  };

  const removeLibrary = async (libId: number, name: string) => {
    const lib = myLibraries.find((l) => l.id === libId);
    if (
      !await confirmDialog({ tone: 'danger', description: `确定删除音效库「${name}」？（共 ${lib?.file_count ?? '?'} 个文件）\n封面与音频文件将一并删除，该操作不可撤销。` })
    )
      return;
    try {
      await deleteLibraryApi(libId);
      toast.success('已删除');
      void fetchMine();
    } catch (e) {
      toast.error(`删除失败：${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const stat = (label: string, value: string | number | null | undefined) =>
    value === null || value === undefined || value === '' ? null : (
      <div className="profile-stat">
        <div className="profile-stat-value">{value}</div>
        <div className="profile-stat-label">{label}</div>
      </div>
    );

  return (
    <div className="profile-page" data-touch={adaptDevice || undefined}>
      <TopBar />
      <div className="profile-scroll osu-scroll">
        <main className="profile-container">
          <section className="profile-hero" aria-label="玩家资料">
            <div className="profile-identity" data-tour="profile-info">
              <Avatar className="profile-avatar">
                <AvatarImage src={safeHttpUrl(user.avatar)} alt={user.username} />
                <AvatarFallback className="bg-[#28243c] text-2xl text-white">
                  {user.username.slice(0, 1).toUpperCase()}
                </AvatarFallback>
              </Avatar>
              <div className="profile-name-block">
                <h1 title={user.username}>{user.username}</h1>
                <p>osu! id · {user.osu_id}</p>
              </div>
              {safeHttpUrl(user.profile_url) && (
                <a href={safeHttpUrl(user.profile_url)} target="_blank" rel="noreferrer" className="profile-osu-link">
                  osu! 主页 <ExternalLink size={16} />
                </a>
              )}
            </div>
            <div className="profile-stats" data-tour="profile-stats">
              {stat('PP', user.pp !== null ? Math.round(user.pp).toLocaleString() : null)}
              {stat('准确率', formatAccuracy(user.accuracy))}
              {stat('全球排名', user.rank !== null ? `#${user.rank.toLocaleString()}` : null)}
              {stat('地区', user.country)}
            </div>
          </section>

          <div className="profile-body">
            <aside className="profile-sidebar">
              <section className="profile-panel profile-bio" data-tour="profile-bio" aria-labelledby="profile-bio-title">
                <h2 id="profile-bio-title" className="profile-panel-title">关于我</h2>
                <Textarea
                  value={bio}
                  maxLength={2000}
                  rows={4}
                  onChange={(e) => setBio(e.target.value)}
                  placeholder="写点什么介绍自己…"
                  aria-label="个人简介"
                  className="profile-bio-input"
                />
                <div className="profile-bio-actions">
                  <Button size="sm" className="profile-primary-action" onClick={saveBio} disabled={savingBio}>
                    <Save size={14} />
                    {savingBio ? '保存中…' : '保存简介'}
                  </Button>
                </div>
              </section>
              {user && <ModQueueProfileCard osuId={user.osu_id} isOwnProfile />}
              <FavoriteSounds favorites={favorites} />
            </aside>

            <div className="profile-main">
              <section className="profile-libraries" data-tour="profile-content" aria-labelledby="profile-libraries-title">
                <div className="profile-section-heading">
                  <h2 id="profile-libraries-title">我的音效库</h2>
                  <span className="profile-section-count">{String(myLibrariesTotal ?? myLibraries.length).padStart(2, '0')}</span>
                  {myLibraries.length > 0 && (
                    <button
                      type="button"
                      className="profile-download-all-btn"
                      disabled={isDownloadingMine}
                      title={
                        isNativeUserSoundDownloadAvailable()
                          ? `下载全部音效到 Hitsound/${user.username}`
                          : '打包下载全部音效 (ZIP)'
                      }
                      onClick={() =>
                        void startUserSoundDownload({
                          kind: 'user',
                          username: user.username,
                          libraries: myLibraries,
                        })
                      }
                    >
                      {isDownloadingMine && downloadState.activeKey === `user:${user.id}` ? (
                        <Loader2 size={14} className="animate-spin" />
                      ) : (
                        <Download size={14} />
                      )}
                      下载全部音效
                    </button>
                  )}
                </div>
                <input
                  ref={coverRef}
                  type="file"
                  accept=".jpg,.jpeg,.png,image/jpeg,image/png"
                  className="hidden"
                  onChange={(e) => {
                    if (coverTarget !== null) void uploadCover(coverTarget, e.target.files?.[0] ?? null);
                    e.target.value = '';
                  }}
                />
                {myLibraries.length === 0 ? (
                  <div className="profile-empty">
                    <span className="profile-empty-icon"><FolderOpen size={24} /></span>
                    <div className="profile-empty-copy">
                      <h3>分享你的第一份音效库</h3>
                      <p>上传音效包，让喜欢的声音被更多人听见。</p>
                    </div>
                    <UploadLibraryButton className="profile-upload-action" />
                  </div>
                ) : (
                  <div className="profile-library-grid">
                    {myLibraries.map((lib) => (
                      <div key={lib.id} className="profile-owned-library">
                        <LibraryCard
                          lib={lib}
                          ownerView
                          onOpen={() => {
                            navigateLibrary(lib.is_system ? 'official' : { kind: 'community', id: lib.id });
                          }}
                        />
                        <div className="profile-library-actions" aria-label={`${lib.library_name} 管理操作`}>
                          <button title="编辑信息" onClick={(e) => { e.stopPropagation(); openEdit(lib); }}>
                            <Pencil size={14} /><span>编辑信息</span>
                          </button>
                          <button title="文件管理" onClick={(e) => { e.stopPropagation(); setFilesTarget(lib); }}>
                            <Files size={14} /><span>文件管理</span>
                          </button>
                          <button title="版本管理" onClick={(e) => { e.stopPropagation(); setVersionsTarget(lib); }}>
                            <History size={14} /><span>版本管理</span>
                          </button>
                          <button title="更换封面" onClick={(e) => {
                            e.stopPropagation();
                            if (uploadingCover.current) return;
                            setCoverTarget(lib.id);
                            coverRef.current?.click();
                          }}>
                            <ImagePlus size={14} /><span>更换封面</span>
                          </button>
                          <button title="删除音效库" className="profile-library-delete" onClick={(e) => {
                            e.stopPropagation();
                            void removeLibrary(lib.id, lib.library_name);
                          }}>
                            <Trash2 size={14} /><span>删除</span>
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              <FavoriteBeatmaps favorites={favorites} />
              <section className="profile-recommendations" data-tour="profile-recs" aria-labelledby="profile-recs-title">
                <div className="profile-section-heading">
                  <h2 id="profile-recs-title">推荐谱面</h2>
                  <span className="profile-section-count">{String(recommendationsTotal ?? recommendations.length).padStart(2, '0')}</span>
                </div>
                <div className="profile-recommendation-form">
                  <AddRecommendationRow disabled={false} onAdd={addRec} />
                </div>
                {recommendations.length === 0 ? (
                  <div className="profile-empty profile-empty-recommendations">
                    <span className="profile-empty-icon"><Music2 size={24} /></span>
                    <div>
                      <h3>分享一张好谱面</h3>
                      <p>还没有推荐过谱面，粘贴一个 osu! 链接试试。</p>
                    </div>
                  </div>
                ) : (
                  <div className="profile-recommendation-list">
                    {recommendations.map((r) => (
                      <BeatmapCard key={r.id} variant="profile" rec={r} canDelete onDelete={(id) => void removeRec(id)} onEditComment={editRecComment} onFavoriteChange={(value) => favorites.changed('beatmap', String(r.beatmapset_id), value)} />
                    ))}
                  </div>
                )}
              </section>

              <ProfileBeatmaps osuId={user.osu_id} onFavoriteChange={(id, value) => favorites.changed('beatmap', String(id), value)} />
            </div>
          </div>
        </main>
      </div>

      {/* 编辑音效库信息 */}
      <Dialog open={editTarget !== null} onOpenChange={(o) => !o && setEditTarget(null)}>
        <DialogContent className="border-[#28243c] bg-[#12111f] text-white">
          <DialogHeader>
            <DialogTitle>编辑音效库</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="edit-name">名称</Label>
              <Input
                id="edit-name"
                value={editName}
                maxLength={60}
                onChange={(e) => setEditName(e.target.value)}
                className="border-[#28243c] bg-[#0e0d18]"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="edit-tags">标签（逗号分隔）</Label>
              <Input
                id="edit-tags"
                value={editTags}
                maxLength={200}
                onChange={(e) => setEditTags(e.target.value)}
                placeholder="如：界面, 清脆, 打击"
                className="border-[#28243c] bg-[#0e0d18]"
              />
            </div>
            <div className="space-y-1.5">
              <Label>可见性</Label>
              <Select
                value={editVisibility}
                onValueChange={(v) => setEditVisibility(v as 'public' | 'private')}
              >
                <SelectTrigger className="border-[#28243c] bg-[#0e0d18]">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className="border-[#28243c] bg-[#12111f] text-white">
                  <SelectItem value="public">公开</SelectItem>
                  <SelectItem value="private">私有（仅自己可见）</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setEditTarget(null)}>取消</Button>
            <Button
              className="bg-[#FF66AB] text-[var(--hsb-on-accent,#2a0f1f)] hover:bg-[#ff7fb6]"
              disabled={savingEdit || !editName.trim()}
              onClick={() => void saveEdit()}
            >
              {savingEdit ? '保存中…' : '保存'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {filesTarget && (
        <LibraryFilesDialog
          lib={filesTarget}
          open
          onOpenChange={(o) => !o && setFilesTarget(null)}
          onChanged={() => void fetchMine()}
        />
      )}

      {/* 版本管理 */}
      {versionsTarget && (
        <VersionsDialog
          lib={versionsTarget}
          open
          onOpenChange={(o) => !o && setVersionsTarget(null)}
          onChanged={() => void fetchMine()}
        />
      )}
    </div>
  );
}
