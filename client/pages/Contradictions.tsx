import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import { useWorkbenchWebSocket } from '../hooks/useWorkbenchWebSocket';

function Contradictions() {
  const queryClient = useQueryClient();
  const [selectedContradiction, setSelectedContradiction] = useState<any>(null);
  const [selectedResolution, setSelectedResolution] = useState<string>('keep_new');
  const [previewData, setPreviewData] = useState<any>(null);
  const [resolutionInProgress, setResolutionInProgress] = useState(false);

  // Fetch contradictions
  const { data, refetch } = useQuery({
    queryKey: ['contradictions'],
    queryFn: () => api.contradictions.list(),
  });

  const queue = data?.queue || [];

  // WebSocket for live updates
  useWorkbenchWebSocket((event) => {
    if (event.type === 'contradiction_resolved' || event.type === 'belief_updated') {
      refetch();
    }
  });

  // Preview mutation
  const previewMutation = useMutation({
    mutationFn: (data: { id: string; resolution: string }) =>
      api.contradictions.resolve(data.id, data.resolution, true),
    onSuccess: (result) => {
      setPreviewData(result);
    },
  });

  // Resolve mutation
  const resolveMutation = useMutation({
    mutationFn: (data: { id: string; resolution: string }) =>
      api.contradictions.resolve(data.id, data.resolution, false),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['contradictions'] });
      setSelectedContradiction(null);
      setPreviewData(null);
      setResolutionInProgress(false);
    },
  });

  const handlePreview = () => {
    if (!selectedContradiction) return;
    previewMutation.mutate({ id: selectedContradiction.id, resolution: selectedResolution });
  };

  const handleResolve = () => {
    if (!selectedContradiction) return;
    setResolutionInProgress(true);
    resolveMutation.mutate({ id: selectedContradiction.id, resolution: selectedResolution });
  };

  return (
    <div>
      <div className="page-header">
        <h1 className="page-title">Contradiction Queue</h1>
        <p className="page-description">
          Triage contradictory beliefs detected by the oracle
        </p>
      </div>

      <div className="card">
        {queue.length === 0 ? (
          <div
            style={{
              padding: '3rem 2rem',
              textAlign: 'center',
              color: 'var(--text-secondary)',
            }}
          >
            <div style={{ fontSize: '2rem', marginBottom: '0.5rem' }}>✓</div>
            <div style={{ fontSize: '1.25rem', fontWeight: 600, marginBottom: '0.25rem' }}>
              No Contradictions
            </div>
            <div style={{ fontSize: '0.875rem' }}>
              All beliefs are consistent. Contradictions will appear here when detected.
            </div>
          </div>
        ) : (
          <>
            <div style={{ overflowX: 'auto', marginBottom: '1rem' }}>
              <table className="table">
                <thead>
                  <tr>
                    <th>Queued At</th>
                    <th>Agent</th>
                    <th>New Belief</th>
                    <th>Conflicting Belief</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {queue.map((item: any) => {
                    const queuedAt = new Date(item.queuedAt * 1000).toLocaleString();
                    return (
                      <tr key={item.id}>
                        <td style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
                          {queuedAt}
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
                            {item.agentId}
                          </code>
                        </td>
                        <td style={{ maxWidth: '300px' }}>
                          <div
                            style={{
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                              fontSize: '0.875rem',
                            }}
                          >
                            {item.newBelief?.text || '—'}
                          </div>
                          <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
                            ID: {item.newBeliefId}
                          </div>
                        </td>
                        <td style={{ maxWidth: '300px' }}>
                          <div
                            style={{
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                              fontSize: '0.875rem',
                            }}
                          >
                            {item.conflictingBelief?.text || '—'}
                          </div>
                          <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
                            ID: {item.conflictingBeliefId}
                          </div>
                        </td>
                        <td>
                          <button
                            className="button"
                            onClick={() => {
                              setSelectedContradiction(item);
                              setPreviewData(null);
                              setSelectedResolution('keep_new');
                            }}
                            style={{ fontSize: '0.875rem', padding: '0.25rem 0.75rem' }}
                          >
                            Resolve
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>

      {/* Resolution Modal */}
      {selectedContradiction && (
        <div
          style={{
            position: 'fixed',
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            background: 'rgba(0, 0, 0, 0.7)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 1000,
            padding: '1rem',
          }}
          onClick={() => {
            if (!resolutionInProgress) {
              setSelectedContradiction(null);
              setPreviewData(null);
            }
          }}
        >
          <div
            className="card"
            style={{ maxWidth: '700px', width: '100%', maxHeight: '90vh', overflow: 'auto' }}
            onClick={(e) => e.stopPropagation()}
          >
            <h3 style={{ marginBottom: '1rem' }}>Resolve Contradiction</h3>

            <div style={{ display: 'grid', gap: '1.5rem', marginBottom: '2rem' }}>
              {/* Belief Comparison */}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1rem' }}>
                <div>
                  <div
                    style={{
                      fontSize: '0.75rem',
                      fontWeight: 600,
                      marginBottom: '0.5rem',
                      color: '#10b981',
                    }}
                  >
                    New Belief
                  </div>
                  <div
                    style={{
                      padding: '0.75rem',
                      background: '#10b98110',
                      border: '1px solid #10b981',
                      borderRadius: '0.375rem',
                      fontSize: '0.875rem',
                    }}
                  >
                    {selectedContradiction.newBelief?.text}
                  </div>
                  <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', marginTop: '0.25rem' }}>
                    ID: {selectedContradiction.newBeliefId}
                  </div>
                </div>

                <div>
                  <div
                    style={{
                      fontSize: '0.75rem',
                      fontWeight: 600,
                      marginBottom: '0.5rem',
                      color: '#ef4444',
                    }}
                  >
                    Conflicting Belief
                  </div>
                  <div
                    style={{
                      padding: '0.75rem',
                      background: '#ef444410',
                      border: '1px solid #ef4444',
                      borderRadius: '0.375rem',
                      fontSize: '0.875rem',
                    }}
                  >
                    {selectedContradiction.conflictingBelief?.text}
                  </div>
                  <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', marginTop: '0.25rem' }}>
                    ID: {selectedContradiction.conflictingBeliefId}
                  </div>
                </div>
              </div>

              {/* Resolution Options */}
              <div>
                <div style={{ fontSize: '0.875rem', fontWeight: 600, marginBottom: '0.75rem' }}>
                  Choose Resolution
                </div>
                <div style={{ display: 'grid', gap: '0.5rem' }}>
                  {[
                    { value: 'keep_new', label: 'Keep New (discard conflicting)' },
                    { value: 'keep_old', label: 'Keep Old (discard new)' },
                    { value: 'negate', label: 'Negate Both (mark both as not current)' },
                    { value: 'retract', label: 'Retract Both (delete both)' },
                  ].map((option) => (
                    <label
                      key={option.value}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        padding: '0.75rem',
                        background:
                          selectedResolution === option.value ? 'var(--bg-tertiary)' : 'transparent',
                        border: `1px solid ${
                          selectedResolution === option.value ? 'var(--primary)' : 'var(--border)'
                        }`,
                        borderRadius: '0.375rem',
                        cursor: 'pointer',
                        fontSize: '0.875rem',
                      }}
                    >
                      <input
                        type="radio"
                        name="resolution"
                        value={option.value}
                        checked={selectedResolution === option.value}
                        onChange={(e) => {
                          setSelectedResolution(e.target.value);
                          setPreviewData(null);
                        }}
                        style={{ marginRight: '0.5rem' }}
                      />
                      {option.label}
                    </label>
                  ))}
                </div>
              </div>

              {/* Preview Deltas */}
              {previewData && (
                <div>
                  <div style={{ fontSize: '0.875rem', fontWeight: 600, marginBottom: '0.75rem' }}>
                    Preview Changes
                  </div>
                  <div
                    style={{
                      padding: '1rem',
                      background: 'var(--bg-tertiary)',
                      borderRadius: '0.375rem',
                      fontSize: '0.75rem',
                    }}
                  >
                    <div style={{ marginBottom: '0.5rem', fontWeight: 600 }}>Before:</div>
                    <pre
                      style={{
                        background: '#0f172a',
                        padding: '0.5rem',
                        borderRadius: '0.25rem',
                        marginBottom: '0.75rem',
                      }}
                    >
                      {JSON.stringify(previewData.deltas.before, null, 2)}
                    </pre>
                    <div style={{ marginBottom: '0.5rem', fontWeight: 600 }}>After:</div>
                    <pre
                      style={{
                        background: '#0f172a',
                        padding: '0.5rem',
                        borderRadius: '0.25rem',
                      }}
                    >
                      {JSON.stringify(previewData.deltas.after, null, 2)}
                    </pre>
                  </div>
                </div>
              )}
            </div>

            {/* Actions */}
            <div style={{ display: 'flex', gap: '0.75rem', justifyContent: 'flex-end' }}>
              <button
                className="button secondary"
                onClick={() => {
                  if (!resolutionInProgress) {
                    setSelectedContradiction(null);
                    setPreviewData(null);
                  }
                }}
                disabled={resolutionInProgress}
              >
                Cancel
              </button>
              <button
                className="button secondary"
                onClick={handlePreview}
                disabled={previewMutation.isPending || resolutionInProgress}
              >
                {previewMutation.isPending ? 'Previewing...' : 'Preview'}
              </button>
              <button
                className="button"
                onClick={handleResolve}
                disabled={resolveMutation.isPending || resolutionInProgress}
              >
                {resolveMutation.isPending ? 'Resolving...' : 'Confirm & Resolve'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default Contradictions;

