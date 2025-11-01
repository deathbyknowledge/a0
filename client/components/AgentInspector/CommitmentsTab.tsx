import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../api/client';

interface CommitmentsTabProps {
  agentId: string;
}

function CommitmentsTab({ agentId }: CommitmentsTabProps) {
  const [view, setView] = useState<'table' | 'gantt'>('table');
  
  const { data, isLoading } = useQuery({
    queryKey: ['commitments', agentId],
    queryFn: () => api.commitments.list(agentId),
  });

  if (isLoading) {
    return <div className="loading">Loading commitments...</div>;
  }

  const pending = data?.commitments.filter((c) => c.status === 'pending') || [];
  const executed = data?.commitments.filter((c) => c.status === 'executed') || [];
  const other = data?.commitments.filter((c) => c.status !== 'pending' && c.status !== 'executed') || [];

  const commitments = data?.commitments || [];

  return (
    <div>
      <div style={{ marginBottom: '1rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div style={{ display: 'flex', gap: '1rem' }}>
          <div style={{ padding: '0.75rem', background: 'var(--bg-tertiary)', borderRadius: '0.375rem' }}>
            <div style={{ fontSize: '0.875rem', color: 'var(--text-secondary)' }}>Pending</div>
            <div style={{ fontSize: '1.5rem', fontWeight: 'bold' }}>{pending.length}</div>
          </div>
          <div style={{ padding: '0.75rem', background: 'var(--bg-tertiary)', borderRadius: '0.375rem' }}>
            <div style={{ fontSize: '0.875rem', color: 'var(--text-secondary)' }}>Executed</div>
            <div style={{ fontSize: '1.5rem', fontWeight: 'bold' }}>{executed.length}</div>
          </div>
          <div style={{ padding: '0.75rem', background: 'var(--bg-tertiary)', borderRadius: '0.375rem' }}>
            <div style={{ fontSize: '0.875rem', color: 'var(--text-secondary)' }}>Other</div>
            <div style={{ fontSize: '1.5rem', fontWeight: 'bold' }}>{other.length}</div>
          </div>
        </div>
        
        <div style={{ display: 'flex', gap: '0.5rem' }}>
          <button
            className={view === 'table' ? 'button' : 'button secondary'}
            onClick={() => setView('table')}
            style={{ fontSize: '0.875rem', padding: '0.375rem 0.75rem' }}
          >
            Table
          </button>
          <button
            className={view === 'gantt' ? 'button' : 'button secondary'}
            onClick={() => setView('gantt')}
            style={{ fontSize: '0.875rem', padding: '0.375rem 0.75rem' }}
          >
            Gantt
          </button>
        </div>
      </div>

      {view === 'table' ? (
        <table className="table">
          <thead>
            <tr>
              <th>ID</th>
              <th>Status</th>
              <th>Due At</th>
              <th>Action</th>
              <th>Created</th>
            </tr>
          </thead>
          <tbody>
            {commitments.map((commitment) => (
              <tr key={commitment.id}>
                <td style={{ fontSize: '0.75rem', fontFamily: 'monospace' }}>
                  {commitment.id.substring(0, 8)}
                </td>
                <td>
                  <span
                    style={{
                      padding: '0.125rem 0.5rem',
                      borderRadius: '0.25rem',
                      fontSize: '0.75rem',
                      fontWeight: 'bold',
                      background:
                        commitment.status === 'pending'
                          ? '#3b82f620'
                          : commitment.status === 'executed'
                          ? '#10b98120'
                          : commitment.status === 'failed'
                          ? '#ef444420'
                          : '#6b728020',
                      color:
                        commitment.status === 'pending'
                          ? '#3b82f6'
                          : commitment.status === 'executed'
                          ? '#10b981'
                          : commitment.status === 'failed'
                          ? '#ef4444'
                          : '#6b7280',
                    }}
                  >
                    {commitment.status}
                  </span>
                </td>
                <td style={{ fontSize: '0.875rem' }}>
                  {new Date(commitment.dueAt * 1000).toLocaleString()}
                </td>
                <td style={{ fontSize: '0.875rem' }}>{commitment.payload.kind}</td>
                <td style={{ fontSize: '0.875rem', color: 'var(--text-secondary)' }}>
                  {new Date(commitment.createdAt * 1000).toLocaleString()}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <div style={{ padding: '1rem', background: 'var(--bg-tertiary)', borderRadius: '0.375rem' }}>
          <h4 style={{ marginBottom: '1rem' }}>Commitment Timeline</h4>
          {commitments.length === 0 ? (
            <div style={{ textAlign: 'center', color: 'var(--text-secondary)', padding: '2rem' }}>
              No commitments to display
            </div>
          ) : (
            <div style={{ display: 'grid', gap: '0.5rem' }}>
              {commitments.map((commitment) => {
                const now = Date.now() / 1000;
                const start = commitment.createdAt;
                const end = commitment.status === 'executed' ? commitment.updatedAt : commitment.dueAt;
                const duration = Math.max(end - start, 1);
                const progress = commitment.status === 'pending' ? ((now - start) / duration) * 100 : 100;
                
                const color =
                  commitment.status === 'pending'
                    ? '#3b82f6'
                    : commitment.status === 'executed'
                    ? '#10b981'
                    : commitment.status === 'failed'
                    ? '#ef4444'
                    : '#6b7280';

                return (
                  <div
                    key={commitment.id}
                    style={{
                      padding: '0.75rem',
                      background: '#0f172a',
                      borderRadius: '0.375rem',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.5rem', fontSize: '0.875rem' }}>
                      <div>
                        <strong>{commitment.payload.kind}</strong> 
                        <span style={{ color: 'var(--text-secondary)', marginLeft: '0.5rem' }}>
                          {commitment.id.substring(0, 8)}
                        </span>
                      </div>
                      <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
                        {new Date(start * 1000).toLocaleTimeString()} → {new Date(end * 1000).toLocaleTimeString()}
                      </div>
                    </div>
                    <div
                      style={{
                        position: 'relative',
                        height: '24px',
                        background: '#1e293b',
                        borderRadius: '0.25rem',
                        overflow: 'hidden',
                      }}
                    >
                      <div
                        style={{
                          position: 'absolute',
                          left: 0,
                          top: 0,
                          bottom: 0,
                          width: `${Math.min(progress, 100)}%`,
                          background: color,
                          transition: 'width 0.3s ease',
                        }}
                      />
                      <div
                        style={{
                          position: 'absolute',
                          left: 0,
                          right: 0,
                          top: 0,
                          bottom: 0,
                          display: 'flex',
                          alignItems: 'center',
                          paddingLeft: '0.5rem',
                          fontSize: '0.75rem',
                          fontWeight: 600,
                          color: '#fff',
                          mixBlendMode: 'difference',
                        }}
                      >
                        {commitment.status}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default CommitmentsTab;
