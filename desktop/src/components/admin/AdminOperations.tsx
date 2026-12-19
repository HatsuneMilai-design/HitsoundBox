import { AdminOperationsPanel } from '@shared/components/AdminOperationsPanel';
import { fetchJson } from '@/lib/api';
import { useStore } from '@/store';

export function AdminOperations() {
  const setTab = useStore(s => s.setAdminTab);
  return <AdminOperationsPanel fetchJson={fetchJson} openBackup={() => setTab('backup')} />;
}
