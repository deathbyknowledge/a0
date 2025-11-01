import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api/client';
import ActionComposer from '../components/ActionComposer';
import { useUser } from '../contexts/UserContext';
import { useWorkbenchWebSocket } from '../hooks/useWorkbenchWebSocket';

function BusConsole() {
  const { role } = useUser();
  const [mode, setMode] = useState<'chat' | 'composer'>('chat');
  const [view, setView] = useState<'form' | 'thread'>('thread');
  const [from, setFrom] = useState('user');
  const [to, setTo] = useState('assistant');
  const [text, setText] = useState('');
  const [conversationId, setConversationId] = useState('default');
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<string | null>(null);

  // Fetch messages for chat view
  const { data: messagesData, refetch } = useQuery({
    queryKey: ['chat-messages', conversationId],
    queryFn: () => api.chat.list(conversationId),
    refetchInterval: view === 'thread' ? 2000 : false, // Auto-refresh in thread view
  });

  // WebSocket for live updates
  useWorkbenchWebSocket((event) => {
    if (event.type === 'message') {
      refetch();
    }
  });

  const handleSendChat = async () => {
    setSending(true);
    setResult(null);
    try {
      await api.chat.send({
        conversationId,
        userId: from,
        text,
        agentId: to,
      });
      setResult('✓ Message sent successfully');
      setText('');
    } catch (err) {
      setResult(`✗ Error: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSending(false);
    }
  };

  return (
    <div>
      <div className="page-header">
        <h1 className="page-title">Bus Console</h1>
        <p className="page-description">
          Send messages and compose actions on the agent bus
        </p>
      </div>

      {role === 'operator' && mode === 'composer' && (
        <div
          style={{
            padding: '1rem',
            background: '#f59e0b20',
            border: '1px solid #f59e0b',
            borderRadius: '0.375rem',
            marginBottom: '1rem',
            color: '#f59e0b',
          }}
        >
          <strong>Operator Mode:</strong> Action Composer is restricted. Only Chat Mode (INFORM) is allowed.
        </div>
      )}

      <div className="card">
        <div style={{ marginBottom: '1rem', display: 'flex', gap: '1rem', justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', gap: '0.5rem' }}>
            <button
              className={`button ${mode === 'chat' ? '' : 'secondary'}`}
              onClick={() => setMode('chat')}
            >
              Chat Mode
            </button>
            <button
              className={`button ${mode === 'composer' ? '' : 'secondary'}`}
              onClick={() => setMode('composer')}
              disabled={role === 'operator'}
              style={role === 'operator' ? { opacity: 0.5, cursor: 'not-allowed' } : {}}
            >
              Action Composer {role === 'operator' && '(Power Only)'}
            </button>
          </div>

          {mode === 'chat' && (
            <div style={{ display: 'flex', gap: '0.5rem' }}>
              <button
                className={`button ${view === 'thread' ? '' : 'secondary'}`}
                onClick={() => setView('thread')}
                style={{ fontSize: '0.875rem', padding: '0.375rem 0.75rem' }}
              >
                Thread View
              </button>
              <button
                className={`button ${view === 'form' ? '' : 'secondary'}`}
                onClick={() => setView('form')}
                style={{ fontSize: '0.875rem', padding: '0.375rem 0.75rem' }}
              >
                Send Form
              </button>
            </div>
          )}
        </div>

        {mode === 'chat' ? (
          view === 'thread' ? (
            <div>
              <div style={{ marginBottom: '1rem' }}>
                <label style={{ display: 'block', marginBottom: '0.5rem', fontSize: '0.875rem' }}>
                  Conversation ID
                </label>
                <input
                  className="input"
                  type="text"
                  value={conversationId}
                  onChange={(e) => setConversationId(e.target.value)}
                  style={{ width: '300px' }}
                />
              </div>

              <div
                style={{
                  height: '500px',
                  overflowY: 'auto',
                  background: 'var(--bg-tertiary)',
                  borderRadius: '0.375rem',
                  padding: '1rem',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '0.75rem',
                }}
              >
                {!messagesData?.messages || messagesData.messages.length === 0 ? (
                  <div style={{ textAlign: 'center', color: 'var(--text-secondary)', paddingTop: '2rem' }}>
                    No messages in this conversation yet
                  </div>
                ) : (
                  messagesData.messages
                    .filter((msg: any) => msg.type === 'INFORM')
                    .map((msg: any) => {
                      const isUser = !msg.src.includes('assistant') && !msg.src.includes('agent');
                      return (
                        <div
                          key={msg.id}
                          style={{
                            alignSelf: isUser ? 'flex-end' : 'flex-start',
                            maxWidth: '70%',
                          }}
                        >
                          <div
                            style={{
                              padding: '0.75rem',
                              background: isUser ? '#3b82f6' : '#2a2a2a',
                              borderRadius: '0.75rem',
                              border: `1px solid ${isUser ? '#3b82f6' : '#404040'}`,
                            }}
                          >
                            <div
                              style={{
                                fontSize: '0.75rem',
                                color: isUser ? '#bfdbfe' : 'var(--text-secondary)',
                                marginBottom: '0.25rem',
                              }}
                            >
                              {msg.src} → {msg.dst}
                            </div>
                            <div style={{ fontSize: '0.875rem' }}>
                              {msg.content?.factText || JSON.stringify(msg.content)}
                            </div>
                            <div
                              style={{
                                fontSize: '0.625rem',
                                color: isUser ? '#bfdbfe' : 'var(--text-secondary)',
                                marginTop: '0.25rem',
                              }}
                            >
                              {new Date(msg.sentAt * 1000).toLocaleTimeString()}
                            </div>
                          </div>
                        </div>
                      );
                    })
                )}
              </div>

              <div style={{ marginTop: '1rem', display: 'flex', gap: '0.5rem' }}>
                <input
                  className="input"
                  type="text"
                  placeholder="Type a message..."
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  onKeyPress={(e) => {
                    if (e.key === 'Enter' && text) {
                      handleSendChat();
                    }
                  }}
                  style={{ flex: 1 }}
                />
                <button
                  className="button"
                  onClick={handleSendChat}
                  disabled={sending || !text}
                >
                  Send
                </button>
              </div>
            </div>
          ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1rem' }}>
              <div>
                <label style={{ display: 'block', marginBottom: '0.5rem', fontSize: '0.875rem' }}>
                  From (User ID)
                </label>
                <input
                  className="input"
                  type="text"
                  value={from}
                  onChange={(e) => setFrom(e.target.value)}
                  style={{ width: '100%' }}
                />
              </div>
              <div>
                <label style={{ display: 'block', marginBottom: '0.5rem', fontSize: '0.875rem' }}>
                  To (Agent ID)
                </label>
                <input
                  className="input"
                  type="text"
                  value={to}
                  onChange={(e) => setTo(e.target.value)}
                  style={{ width: '100%' }}
                />
              </div>
            </div>

            <div>
              <label style={{ display: 'block', marginBottom: '0.5rem', fontSize: '0.875rem' }}>
                Conversation ID
              </label>
              <input
                className="input"
                type="text"
                value={conversationId}
                onChange={(e) => setConversationId(e.target.value)}
                style={{ width: '100%' }}
              />
            </div>

            <div>
              <label style={{ display: 'block', marginBottom: '0.5rem', fontSize: '0.875rem' }}>
                Message Text
              </label>
              <textarea
                className="input"
                value={text}
                onChange={(e) => setText(e.target.value)}
                rows={4}
                style={{ width: '100%', resize: 'vertical' }}
              />
            </div>

            <button
              className="button"
              onClick={handleSendChat}
              disabled={sending || !text}
            >
              {sending ? 'Sending...' : 'Send INFORM'}
            </button>

            {result && (
              <div
                style={{
                  padding: '0.75rem',
                  borderRadius: '0.375rem',
                  background: result.startsWith('✓') ? '#10b98120' : '#ef444420',
                  border: `1px solid ${result.startsWith('✓') ? '#10b981' : '#ef4444'}`,
                  color: result.startsWith('✓') ? '#10b981' : '#ef4444',
                }}
              >
                {result}
              </div>
            )}
          </div>
          )
        ) : (
          <ActionComposer />
        )}
      </div>
    </div>
  );
}

export default BusConsole;

