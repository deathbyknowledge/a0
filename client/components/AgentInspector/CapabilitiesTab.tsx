import { useQuery } from '@tanstack/react-query';
import { api } from '../../api/client';

interface CapabilitiesTabProps {
  agentId: string;
}

function CapabilitiesTab({ agentId }: CapabilitiesTabProps) {
  const { data, isLoading } = useQuery({
    queryKey: ['capabilities', agentId],
    queryFn: () => api.capabilities.list(agentId),
  });

  if (isLoading) {
    return <div className="loading">Loading capabilities...</div>;
  }

  return (
    <div>
      <h3 style={{ marginBottom: '1rem' }}>
        Registered Capabilities ({data?.capabilities.length || 0})
      </h3>

      {data?.capabilities.map((cap) => (
        <div
          key={cap.name}
          style={{
            padding: '1rem',
            background: 'var(--bg-tertiary)',
            borderRadius: '0.375rem',
            marginBottom: '1rem',
          }}
        >
          <h4 style={{ marginBottom: '0.5rem' }}>
            <code>{cap.name}</code>
          </h4>
          {cap.precond ? (
            <div>
              <div style={{ fontSize: '0.875rem', color: 'var(--text-secondary)', marginBottom: '0.25rem' }}>
                Precondition:
              </div>
              <pre style={{
                background: 'var(--bg-primary)',
                padding: '0.5rem',
                borderRadius: '0.25rem',
                fontSize: '0.75rem',
                overflow: 'auto',
              }}>
                {JSON.stringify(cap.precond, null, 2)}
              </pre>
            </div>
          ) : (
            <div style={{ fontSize: '0.875rem', color: 'var(--text-secondary)' }}>
              No precondition
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

export default CapabilitiesTab;

