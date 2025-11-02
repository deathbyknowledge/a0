import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import { useNavigate } from 'react-router-dom';

function ProgramManager() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [editingAgent, setEditingAgent] = useState<string | null>(null);
  const [creatingNew, setCreatingNew] = useState(false);
  const [newAgentId, setNewAgentId] = useState('');
  const [programText, setProgramText] = useState('');
  const [previewData, setPreviewData] = useState<any>(null);
  const [showBanner, setShowBanner] = useState(false);

  const { data, isLoading } = useQuery({
    queryKey: ['agents'],
    queryFn: () => api.agents.list(),
  });

  // Preview mutation
  const previewMutation = useMutation({
    mutationFn: (data: { agentId: string; text: string }) => api.program.preview(data),
    onSuccess: (result) => {
      setPreviewData(result);
    },
  });

  // Install mutation
  const installMutation = useMutation({
    mutationFn: (data: { agentId: string; text: string }) => api.program.install(data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['agents'] });
      setShowBanner(true);
      setEditingAgent(null);
      setPreviewData(null);
      setProgramText('');
      setTimeout(() => setShowBanner(false), 5000);
    },
  });

  // Create agent mutation
  const createMutation = useMutation({
    mutationFn: (data: { id: string; programSource: string }) => api.agents.create(data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['agents'] });
      setShowBanner(true);
      setCreatingNew(false);
      setNewAgentId('');
      setProgramText('');
      setPreviewData(null);
      setTimeout(() => setShowBanner(false), 5000);
    },
  });

  const handleEditProgram = async (agentId: string) => {
    // Fetch current program
    try {
      const agent = await api.agents.get(agentId);
      setProgramText(agent.programSource || '');
      setEditingAgent(agentId);
      setPreviewData(null);
    } catch (err) {
      setProgramText('');
      setEditingAgent(agentId);
    }
  };

  const handlePreview = () => {
    if (!editingAgent) return;
    previewMutation.mutate({ agentId: editingAgent, text: programText });
  };

  const handleInstall = () => {
    if (!editingAgent) return;
    installMutation.mutate({ agentId: editingAgent, text: programText });
  };

  const handleCreateNew = () => {
    setCreatingNew(true);
    setProgramText(`; New Agent Program
(timegrain := 500)
(capabilities := (respond TRUE))

(commit (?who INFORM ?text)
  TRUE
  (myself (DO now respond :to ?who :text ?text))
)`);
    setPreviewData(null);
  };

  const handleCreateAgent = () => {
    if (!newAgentId || !programText) return;
    createMutation.mutate({ id: newAgentId, programSource: programText });
  };

  const handlePreviewNew = () => {
    if (!newAgentId) return;
    previewMutation.mutate({ agentId: newAgentId, text: programText });
  };

  return (
    <div>
      <div className="page-header">
        <h1 className="page-title">Program Manager</h1>
        <p className="page-description">
          Create and manage agent programs
        </p>
      </div>

      {showBanner && (
        <div
          style={{
            padding: '1rem',
            background: '#10b98120',
            border: '1px solid #10b981',
            borderRadius: '0.375rem',
            marginBottom: '1rem',
            color: '#10b981',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
          }}
        >
          <div>
            <strong>Program installed successfully!</strong> Only new commitments are affected.
            <div style={{ fontSize: '0.875rem', marginTop: '0.25rem', opacity: 0.8 }}>
              Future: "Re-plan" option for existing commitments
            </div>
          </div>
          <button
            className="button secondary"
            onClick={() => setShowBanner(false)}
            style={{ fontSize: '0.875rem', padding: '0.25rem 0.75rem' }}
          >
            Dismiss
          </button>
        </div>
      )}

      <div style={{ marginBottom: '1rem' }}>
        <button
          className="button"
          onClick={handleCreateNew}
        >
          + Create New Agent
        </button>
      </div>

      <div className="card">
        {isLoading ? (
          <div className="loading">Loading agents...</div>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Agent ID</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {data?.agents.map((agentId) => (
                <tr key={agentId}>
                  <td>{agentId}</td>
                  <td>
                    <button
                      className="button secondary"
                      onClick={() => navigate(`/agent/${agentId}`)}
                      style={{ marginRight: '0.5rem', fontSize: '0.875rem', padding: '0.375rem 0.75rem' }}
                    >
                      Inspect
                    </button>
                    <button
                      className="button secondary"
                      onClick={() => handleEditProgram(agentId)}
                      style={{ fontSize: '0.875rem', padding: '0.375rem 0.75rem' }}
                    >
                      Edit Program
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {/* Edit/Preview Modal */}
      {editingAgent && (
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
            setEditingAgent(null);
            setPreviewData(null);
          }}
        >
          <div
            className="card"
            style={{ maxWidth: '900px', width: '100%', maxHeight: '90vh', overflow: 'auto' }}
            onClick={(e) => e.stopPropagation()}
          >
            <h3 style={{ marginBottom: '1rem' }}>Edit Program: {editingAgent}</h3>

            <div style={{ marginBottom: '1rem' }}>
              <label style={{ display: 'block', marginBottom: '0.5rem', fontSize: '0.875rem', fontWeight: 500 }}>
                Program Source (DSL)
              </label>
              <textarea
                className="input"
                value={programText}
                onChange={(e) => setProgramText(e.target.value)}
                rows={15}
                style={{ width: '100%', fontFamily: 'monospace', fontSize: '0.875rem' }}
                placeholder="(commit ...)"
              />
            </div>

            {previewData && (
              <div style={{ marginBottom: '1rem' }}>
                <h4 style={{ marginBottom: '0.75rem' }}>Preview Changes</h4>

                {/* Timegrain */}
                {previewData.diff.timegrain.old !== previewData.diff.timegrain.new && (
                  <div style={{ marginBottom: '1rem', padding: '0.75rem', background: '#f59e0b20', borderRadius: '0.375rem' }}>
                    <strong>Timegrain:</strong> {previewData.diff.timegrain.old}ms → {previewData.diff.timegrain.new}ms
                  </div>
                )}

                {/* Rules */}
                {(previewData.diff.rules.added.length > 0 || previewData.diff.rules.removed.length > 0) && (
                  <div style={{ marginBottom: '1rem' }}>
                    <div style={{ fontSize: '0.875rem', fontWeight: 600, marginBottom: '0.5rem' }}>Rules:</div>
                    {previewData.diff.rules.added.length > 0 && (
                      <div style={{ marginBottom: '0.5rem' }}>
                        <span style={{ color: '#10b981', fontWeight: 600 }}>+ {previewData.diff.rules.added.length} added</span>
                      </div>
                    )}
                    {previewData.diff.rules.removed.length > 0 && (
                      <div>
                        <span style={{ color: '#ef4444', fontWeight: 600 }}>- {previewData.diff.rules.removed.length} removed</span>
                      </div>
                    )}
                  </div>
                )}

                {/* Capabilities */}
                {(previewData.diff.capabilities.added.length > 0 ||
                  previewData.diff.capabilities.removed.length > 0 ||
                  previewData.diff.capabilities.modified.length > 0) && (
                  <div style={{ marginBottom: '1rem' }}>
                    <div style={{ fontSize: '0.875rem', fontWeight: 600, marginBottom: '0.5rem' }}>Capabilities:</div>
                    {previewData.diff.capabilities.added.length > 0 && (
                      <div style={{ marginBottom: '0.5rem' }}>
                        <span style={{ color: '#10b981', fontWeight: 600 }}>
                          + {previewData.diff.capabilities.added.map((c: any) => c.name).join(', ')}
                        </span>
                      </div>
                    )}
                    {previewData.diff.capabilities.removed.length > 0 && (
                      <div style={{ marginBottom: '0.5rem' }}>
                        <span style={{ color: '#ef4444', fontWeight: 600 }}>
                          - {previewData.diff.capabilities.removed.map((c: any) => c.name).join(', ')}
                        </span>
                      </div>
                    )}
                    {previewData.diff.capabilities.modified.length > 0 && (
                      <div>
                        <span style={{ color: '#f59e0b', fontWeight: 600 }}>
                          ~ {previewData.diff.capabilities.modified.map((c: any) => c.name).join(', ')} (preconditions changed)
                        </span>
                      </div>
                    )}
                  </div>
                )}

                {/* Initial Beliefs */}
                {previewData.diff.initialBeliefs.additions.length > 0 && (
                  <div>
                    <div style={{ fontSize: '0.875rem', fontWeight: 600, marginBottom: '0.5rem' }}>Initial Beliefs:</div>
                    <div style={{ color: '#10b981' }}>
                      + {previewData.diff.initialBeliefs.additions.length} belief(s)
                    </div>
                  </div>
                )}
              </div>
            )}

            <div style={{ display: 'flex', gap: '0.75rem', justifyContent: 'flex-end' }}>
              <button
                className="button secondary"
                onClick={() => {
                  setEditingAgent(null);
                  setPreviewData(null);
                }}
              >
                Cancel
              </button>
              <button
                className="button secondary"
                onClick={handlePreview}
                disabled={previewMutation.isPending || !programText}
              >
                {previewMutation.isPending ? 'Previewing...' : 'Preview Changes'}
              </button>
              <button
                className="button"
                onClick={handleInstall}
                disabled={installMutation.isPending || !programText}
              >
                {installMutation.isPending ? 'Installing...' : 'Install Program'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Create New Agent Modal */}
      {creatingNew && (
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
            setCreatingNew(false);
            setNewAgentId('');
            setPreviewData(null);
          }}
        >
          <div
            className="card"
            style={{ maxWidth: '900px', width: '100%', maxHeight: '90vh', overflow: 'auto' }}
            onClick={(e) => e.stopPropagation()}
          >
            <h3 style={{ marginBottom: '1rem' }}>Create New Agent</h3>

            <div style={{ marginBottom: '1rem' }}>
              <label style={{ display: 'block', marginBottom: '0.5rem', fontSize: '0.875rem', fontWeight: 500 }}>
                Agent ID
              </label>
              <input
                type="text"
                className="input"
                value={newAgentId}
                onChange={(e) => setNewAgentId(e.target.value)}
                placeholder="e.g., helper, researcher, scheduler"
                style={{ width: '100%' }}
              />
            </div>

            <div style={{ marginBottom: '1rem' }}>
              <label style={{ display: 'block', marginBottom: '0.5rem', fontSize: '0.875rem', fontWeight: 500 }}>
                Program Source (DSL)
              </label>
              <textarea
                className="input"
                value={programText}
                onChange={(e) => setProgramText(e.target.value)}
                rows={15}
                style={{ width: '100%', fontFamily: 'monospace', fontSize: '0.875rem' }}
                placeholder="(commit ...)"
              />
            </div>

            {previewData && (
              <div style={{ marginBottom: '1rem' }}>
                <h4 style={{ marginBottom: '0.75rem' }}>Preview Program</h4>

                {/* Timegrain */}
                <div style={{ marginBottom: '1rem', padding: '0.75rem', background: '#3b82f620', borderRadius: '0.375rem' }}>
                  <strong>Timegrain:</strong> {previewData.newSpec.timegrainMs}ms
                </div>

                {/* Rules */}
                {previewData.newSpec.rules.length > 0 && (
                  <div style={{ marginBottom: '1rem' }}>
                    <div style={{ fontSize: '0.875rem', fontWeight: 600, marginBottom: '0.5rem' }}>Rules:</div>
                    <div style={{ color: '#10b981' }}>
                      {previewData.newSpec.rules.length} rule(s) defined
                    </div>
                  </div>
                )}

                {/* Capabilities */}
                {previewData.newSpec.capabilityDefs.length > 0 && (
                  <div style={{ marginBottom: '1rem' }}>
                    <div style={{ fontSize: '0.875rem', fontWeight: 600, marginBottom: '0.5rem' }}>Capabilities:</div>
                    <div style={{ color: '#10b981' }}>
                      {previewData.newSpec.capabilityDefs.map((c: any) => c.name).join(', ')}
                    </div>
                  </div>
                )}

                {/* Initial Beliefs */}
                {previewData.newSpec.initialBeliefs.length > 0 && (
                  <div>
                    <div style={{ fontSize: '0.875rem', fontWeight: 600, marginBottom: '0.5rem' }}>Initial Beliefs:</div>
                    <div style={{ color: '#10b981' }}>
                      {previewData.newSpec.initialBeliefs.length} belief(s)
                    </div>
                  </div>
                )}
              </div>
            )}

            <div style={{ display: 'flex', gap: '0.75rem', justifyContent: 'flex-end' }}>
              <button
                className="button secondary"
                onClick={() => {
                  setCreatingNew(false);
                  setNewAgentId('');
                  setPreviewData(null);
                }}
              >
                Cancel
              </button>
              <button
                className="button secondary"
                onClick={handlePreviewNew}
                disabled={previewMutation.isPending || !newAgentId || !programText}
              >
                {previewMutation.isPending ? 'Previewing...' : 'Preview Program'}
              </button>
              <button
                className="button"
                onClick={handleCreateAgent}
                disabled={createMutation.isPending || !newAgentId || !programText}
              >
                {createMutation.isPending ? 'Creating...' : 'Create Agent'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default ProgramManager;
