import { CustomCursorLayer } from '../components/CustomCursorLayer';
import { useDesktopStore } from './desktopStore';
import './CustomCursor.css';

export function CustomCursor() {
  const enabled = useDesktopStore((s) => s.settings.customCursor);
  const performanceMode = useDesktopStore((s) => s.settings.performanceMode);
  return <CustomCursorLayer themeCursor={enabled} dragCursors={enabled} performanceMode={performanceMode} />;
}
