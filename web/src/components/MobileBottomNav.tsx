import { AudioLines, Calendar, Home, SlidersHorizontal } from 'lucide-react';
import { useStore } from '@/store';
import './MobileBottomNav.css';

export default function MobileBottomNav() {
  const view = useStore((s) => s.view);
  const navigateLibrary = useStore((s) => s.navigateLibrary);
  const openModQueue = useStore((s) => s.openModQueue);
  const setView = useStore((s) => s.setView);

  const items = [
    {
      key: 'library',
      label: '首页',
      icon: Home,
      active: view === 'library',
      testId: 'mobile-nav-library',
      onClick: () => navigateLibrary('official'),
    },
    {
      key: 'workshop',
      label: '工坊',
      icon: SlidersHorizontal,
      active: view === 'workshop',
      testId: 'mobile-nav-workshop',
      onClick: () => setView('workshop'),
    },
    {
      key: 'modqueue',
      label: '活动',
      icon: Calendar,
      active: view === 'modqueue',
      testId: 'mobile-nav-modqueue',
      onClick: () => openModQueue(null, 'events'),
    },
    {
      key: 'editor',
      label: '编辑器',
      icon: AudioLines,
      active: view === 'editor',
      testId: 'mobile-nav-editor',
      onClick: () => setView('editor'),
    },
  ] as const;

  return (
    <nav className="hsb-mobile-bottom-nav" aria-label="主导航" data-testid="mobile-bottom-nav">
      {items.map(({ key, label, icon: Icon, active, testId, onClick }) => (
        <button
          key={key}
          type="button"
          className={`hsb-mobile-nav-item${active ? ' is-active' : ''}`}
          aria-current={active ? 'page' : undefined}
          data-testid={testId}
          onClick={onClick}
        >
          <span className="hsb-mobile-nav-pill" aria-hidden="true">
            <Icon size={20} />
          </span>
          <span className="hsb-mobile-nav-label">{label}</span>
        </button>
      ))}
    </nav>
  );
}
