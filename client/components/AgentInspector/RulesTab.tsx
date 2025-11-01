import { useQuery } from '@tanstack/react-query';
import { api } from '../../api/client';

interface RulesTabProps {
  agentId: string;
}

function RulesTab({ agentId }: RulesTabProps) {
  const { data: rulesData, isLoading: rulesLoading } = useQuery({
    queryKey: ['rules', agentId],
    queryFn: () => api.rules.list(agentId),
  });

  const { data: tracesData, isLoading: tracesLoading } = useQuery({
    queryKey: ['rule-traces', agentId],
    queryFn: () => api.rules.traces(agentId, 20),
  });

  if (rulesLoading) {
    return <div className="loading">Loading rules...</div>;
  }

  return (
    <div>
      <div style={{ marginBottom: '2rem' }}>
        <h3 style={{ marginBottom: '1rem' }}>Rules ({rulesData?.rules.length || 0})</h3>
        {rulesData?.rules.map((rule) => (
          <div
            key={rule.index}
            style={{
              padding: '0.75rem',
              background: 'var(--bg-tertiary)',
              borderRadius: '0.375rem',
              marginBottom: '0.5rem',
            }}
          >
            <strong>Rule {rule.index}:</strong> {rule.type}
          </div>
        ))}
      </div>

      <div>
        <h3 style={{ marginBottom: '1rem' }}>Rule Tracer (Last 20 ticks)</h3>
        {tracesLoading ? (
          <div className="loading">Loading traces...</div>
        ) : tracesData?.traces.length === 0 ? (
          <p style={{ color: 'var(--text-secondary)' }}>No traces yet</p>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Tick At</th>
                <th>Rule</th>
                <th>Mental Result</th>
                <th>Effects</th>
                <th>Why Not?</th>
              </tr>
            </thead>
            <tbody>
              {tracesData?.traces.map((trace) => (
                <tr key={trace.id}>
                  <td>{new Date(trace.tickAt * 1000).toLocaleString()}</td>
                  <td>Rule {trace.ruleIndex}</td>
                  <td>
                    <span className={`badge ${trace.mentalResult === 'T' ? 'executed' : trace.mentalResult === 'F' ? 'failed' : ''}`}>
                      {trace.mentalResult}
                    </span>
                  </td>
                  <td>{trace.effectsCommitted}</td>
                  <td style={{ color: 'var(--text-secondary)', fontSize: '0.875rem' }}>
                    {trace.whyNotReason || '-'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

export default RulesTab;

