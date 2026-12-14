import { CustomCursorLayer } from './CustomCursorLayer';
import { useWebSettings } from '@/lib/webSettings';

export function WebCustomCursor() {
  const settings = useWebSettings();
  return (
    <CustomCursorLayer
      themeCursor={settings.customThemeCursor}
      dragCursors={settings.customDragCursors}
      performanceMode={settings.performanceMode}
    />
  );
}
