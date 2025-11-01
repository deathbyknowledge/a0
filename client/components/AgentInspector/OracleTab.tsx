import { useState, useEffect } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/client';
import { useWorkbenchWebSocket } from '../../hooks/useWorkbenchWebSocket';

interface OracleTabProps {
  agentId: string;
}

function OracleTab({ agentId }: OracleTabProps) {
  const queryClient = useQueryClient();
  const [operationFilter, setOperationFilter] = useState<string>('');
  const [verdictFilter, setVerdictFilter] = useState<string>('');
  const [expandedRow, setExpandedRow] = useState<string | null>(null);
  
  // Fetch oracle config
  const { data: configData } = useQuery({
    queryKey: ['oracle', 'config'],
    queryFn: () => api.oracle.getConfig(),
  });

  const config = configData?.config || {};

  // Fetch oracle logs
  const { data: logsData, refetch: refetchLogs } = useQuery({
    queryKey: ['oracle', 'logs', agentId, operationFilter, verdictFilter],
    queryFn: () =>
      api.oracle.getLogs({
        agent: agentId,
        operation: operationFilter || undefined,
        verdict: verdictFilter || undefined,
        limit: 100,
      }),
  });

  const logs = logsData?.logs || [];

  // Update config mutation
  const updateConfigMutation = useMutation({
    mutationFn: (newConfig: any) => api.oracle.updateConfig(newConfig),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['oracle', 'config'] });
    },
  });

  const handleThresholdChange = (key: string, value: number) => {
    const newConfig = { ...config, [key]: value };
    updateConfigMutation.mutate(newConfig);
  };

  // WebSocket for live updates
  useWorkbenchWebSocket((event) => {
    if (event.type === 'oracle_config_updated') {
      queryClient.invalidateQueries({ queryKey: ['oracle', 'config'] });
    }
    // Refetch logs on oracle evaluations (could be more specific)
    if (event.type === 'belief_updated') {
      refetchLogs();
    }
  });

  return (
    <div>
      <h3 style={{ marginBottom: '1rem' }}>Oracle Configuration</h3>

      {/* Threshold Controls */}
      <div
        style={{
          padding: '1.5rem',
          background: 'var(--bg-tertiary)',
          borderRadius: '0.375rem',
          marginBottom: '2rem',
        }}
      >
        <h4 style={{ marginBottom: '1rem', fontSize: '1rem', fontWeight: 600 }}>Thresholds</h4>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '2rem' }}>
          <div>
            <label
              style={{
                display: 'block',
                marginBottom: '0.5rem',
                fontSize: '0.875rem',
                fontWeight: 500,
              }}
            >
              Entailment Threshold
            </label>
            <input
              type="range"
              min="0"
              max="1"
              step="0.05"
              value={config.entailmentThreshold ?? 0.7}
              onChange={(e) => handleThresholdChange('entailmentThreshold', parseFloat(e.target.value))}
              style={{ width: '100%', marginBottom: '0.25rem' }}
            />
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.75rem' }}>
              <span>0.0</span>
              <span style={{ fontWeight: 'bold', fontSize: '1rem' }}>
                {(config.entailmentThreshold ?? 0.7).toFixed(2)}
              </span>
              <span>1.0</span>
            </div>
            <div
              style={{
                fontSize: '0.75rem',
                color: 'var(--text-secondary)',
                marginTop: '0.5rem',
              }}
            >
              Minimum confidence to return T (true) for entailment queries
            </div>
          </div>

          <div>
            <label
              style={{
                display: 'block',
                marginBottom: '0.5rem',
                fontSize: '0.875rem',
                fontWeight: 500,
              }}
            >
              Contradiction Threshold
            </label>
            <input
              type="range"
              min="0"
              max="1"
              step="0.05"
              value={config.contradictionThreshold ?? 0.8}
              onChange={(e) =>
                handleThresholdChange('contradictionThreshold', parseFloat(e.target.value))
              }
              style={{ width: '100%', marginBottom: '0.25rem' }}
            />
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.75rem' }}>
              <span>0.0</span>
              <span style={{ fontWeight: 'bold', fontSize: '1rem' }}>
                {(config.contradictionThreshold ?? 0.8).toFixed(2)}
              </span>
              <span>1.0</span>
            </div>
            <div
              style={{
                fontSize: '0.75rem',
                color: 'var(--text-secondary)',
                marginTop: '0.5rem',
              }}
            >
              Minimum confidence to flag beliefs as contradictory
            </div>
          </div>
        </div>
      </div>

      {/* Verdict Logs */}
      <div>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem' }}>
          <h4 style={{ fontSize: '1rem', fontWeight: 600 }}>Verdict Logs</h4>
          <div style={{ display: 'flex', gap: '0.5rem' }}>
            <select
              className="input"
              value={operationFilter}
              onChange={(e) => setOperationFilter(e.target.value)}
              style={{ fontSize: '0.875rem', padding: '0.25rem 0.5rem' }}
            >
              <option value="">All Operations</option>
              <option value="entailedBy">entailedBy</option>
              <option value="contradicts">contradicts</option>
            </select>
            <select
              className="input"
              value={verdictFilter}
              onChange={(e) => setVerdictFilter(e.target.value)}
              style={{ fontSize: '0.875rem', padding: '0.25rem 0.5rem' }}
            >
              <option value="">All Verdicts</option>
              <option value="T">T (True)</option>
              <option value="F">F (False)</option>
              <option value="U">U (Unknown)</option>
            </select>
          </div>
        </div>

        {logs.length === 0 ? (
          <div
            style={{
              padding: '2rem',
              textAlign: 'center',
              color: 'var(--text-secondary)',
              background: 'var(--bg-tertiary)',
              borderRadius: '0.375rem',
            }}
          >
            No oracle logs found
          </div>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table className="table">
              <thead>
                <tr>
                  <th>Timestamp</th>
                  <th>Operation</th>
                  <th>Verdict</th>
                  <th>Query</th>
                  <th>Explanation</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {logs.map((log: any) => {
                  const timestamp = new Date(log.timestamp * 1000).toLocaleString();
                  const query = JSON.parse(log.queryJson || '{}');
                  const beliefIds = JSON.parse(log.beliefIdsJson || '[]');
                  const isExpanded = expandedRow === log.id;

                  return (
                    <>
                      <tr
                        key={log.id}
                        style={{ cursor: 'pointer' }}
                        onClick={() => setExpandedRow(isExpanded ? null : log.id)}
                      >
                        <td style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
                          {timestamp}
                        </td>
                        <td>
                          <code
                            style={{
                              padding: '0.125rem 0.375rem',
                              background: 'var(--bg-tertiary)',
                              borderRadius: '0.25rem',
                              fontSize: '0.75rem',
                            }}
                          >
                            {log.operation}
                          </code>
                        </td>
                        <td>
                          <span
                            style={{
                              display: 'inline-block',
                              padding: '0.125rem 0.5rem',
                              borderRadius: '0.25rem',
                              fontSize: '0.75rem',
                              fontWeight: 'bold',
                              background:
                                log.verdict === 'T'
                                  ? '#10b98120'
                                  : log.verdict === 'F'
                                  ? '#ef444420'
                                  : '#f59e0b20',
                              color:
                                log.verdict === 'T'
                                  ? '#10b981'
                                  : log.verdict === 'F'
                                  ? '#ef4444'
                                  : '#f59e0b',
                            }}
                          >
                            {log.verdict}
                          </span>
                        </td>
                        <td style={{ fontSize: '0.875rem', maxWidth: '300px' }}>
                          <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {query.text || JSON.stringify(query).substring(0, 50)}
                          </div>
                        </td>
                        <td style={{ fontSize: '0.875rem', maxWidth: '400px' }}>
                          <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {log.explanation || '—'}
                          </div>
                        </td>
                        <td>
                          <button
                            className="button secondary"
                            style={{ fontSize: '0.75rem', padding: '0.25rem 0.5rem' }}
                          >
                            {isExpanded ? '▲' : '▼'}
                          </button>
                        </td>
                      </tr>
                      {isExpanded && (
                        <tr>
                          <td colSpan={6} style={{ background: 'var(--bg-tertiary)', padding: '1rem' }}>
                            <div style={{ display: 'grid', gap: '1rem' }}>
                              <div>
                                <div
                                  style={{
                                    fontSize: '0.75rem',
                                    fontWeight: 600,
                                    marginBottom: '0.25rem',
                                  }}
                                >
                                  Query
                                </div>
                                <pre
                                  style={{
                                    fontSize: '0.75rem',
                                    background: '#0f172a',
                                    padding: '0.75rem',
                                    borderRadius: '0.25rem',
                                    overflow: 'auto',
                                  }}
                                >
                                  {JSON.stringify(query, null, 2)}
                                </pre>
                              </div>

                              {beliefIds.length > 0 && (
                                <div>
                                  <div
                                    style={{
                                      fontSize: '0.75rem',
                                      fontWeight: 600,
                                      marginBottom: '0.25rem',
                                    }}
                                  >
                                    Used Belief IDs ({beliefIds.length})
                                  </div>
                                  <div
                                    style={{
                                      display: 'flex',
                                      flexWrap: 'wrap',
                                      gap: '0.5rem',
                                    }}
                                  >
                                    {beliefIds.map((id: string) => (
                                      <code
                                        key={id}
                                        style={{
                                          padding: '0.25rem 0.5rem',
                                          background: '#0f172a',
                                          borderRadius: '0.25rem',
                                          fontSize: '0.75rem',
                                        }}
                                      >
                                        {id}
                                      </code>
                                    ))}
                                  </div>
                                </div>
                              )}

                              {log.explanation && (
                                <div>
                                  <div
                                    style={{
                                      fontSize: '0.75rem',
                                      fontWeight: 600,
                                      marginBottom: '0.25rem',
                                    }}
                                  >
                                    Explanation
                                  </div>
                                  <div
                                    style={{
                                      fontSize: '0.875rem',
                                      padding: '0.75rem',
                                      background: '#0f172a',
                                      borderRadius: '0.25rem',
                                    }}
                                  >
                                    {log.explanation}
                                  </div>
                                </div>
                              )}
                            </div>
                          </td>
                        </tr>
                      )}
                    </>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div
        style={{
          marginTop: '1rem',
          padding: '0.75rem',
          background: '#1e293b',
          borderRadius: '0.375rem',
          fontSize: '0.75rem',
          color: 'var(--text-secondary)',
        }}
      >
        <strong>Note:</strong> Oracle evaluations are logged automatically when B(...) queries are evaluated
        or when contradiction checks occur during belief assimilation. Adjust thresholds to control how
        conservative or liberal the oracle is.
      </div>
    </div>
  );
}

export default OracleTab;
