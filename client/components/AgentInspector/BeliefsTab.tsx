import { useQuery } from '@tanstack/react-query';
import { api } from '../../api/client';

interface BeliefsTabProps {
  agentId: string;
}

function BeliefsTab({ agentId }: BeliefsTabProps) {
  const { data, isLoading } = useQuery({
    queryKey: ['beliefs', agentId],
    queryFn: () => api.beliefs.list(agentId),
  });

  if (isLoading) {
    return <div className="loading">Loading beliefs...</div>;
  }

  return (
    <div>
      <h3 style={{ marginBottom: '1rem' }}>Current Beliefs ({data?.current.length || 0})</h3>
      
      {data?.current.length === 0 ? (
        <p style={{ color: 'var(--text-secondary)' }}>No beliefs yet</p>
      ) : (
        <table className="table">
          <thead>
            <tr>
              <th>Text</th>
              <th>About Time</th>
              <th>Asserted At</th>
              <th>Source</th>
              <th>Confidence</th>
            </tr>
          </thead>
          <tbody>
            {data?.current.map((belief) => (
              <tr key={belief.id}>
                <td style={{ maxWidth: '300px' }}>{belief.text}</td>
                <td>{belief.aboutTime || '-'}</td>
                <td>{new Date(belief.assertedAt * 1000).toLocaleString()}</td>
                <td><code style={{ fontSize: '0.75rem' }}>{belief.source}</code></td>
                <td>{belief.confidence?.toFixed(2) || '-'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

export default BeliefsTab;

