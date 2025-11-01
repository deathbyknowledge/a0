import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import ReactFlow, { Background } from 'reactflow';
import type { Node, Edge } from 'reactflow';
import 'reactflow/dist/style.css';
import { api } from '../api/client';
import { useWorkbenchWebSocket } from '../hooks/useWorkbenchWebSocket';
import { useEffect, useState } from 'react';

function SocietyView() {
  const navigate = useNavigate();
  const { subscribe, isConnected } = useWorkbenchWebSocket();
  const [nodes, setNodes] = useState<Node[]>([]);
  const [edges, setEdges] = useState<Edge[]>([]);

  const { data: agentsList, isLoading } = useQuery({
    queryKey: ['agents'],
    queryFn: () => api.agents.list(),
  });

  const { data: agentsData } = useQuery({
    queryKey: ['agents-details', agentsList?.agents],
    queryFn: async () => {
      if (!agentsList?.agents) return [];
      return Promise.all(
        agentsList.agents.map((id) => api.agents.get(id))
      );
    },
    enabled: !!agentsList?.agents,
  });

  // Fetch recent messages to extract users
  const { data: messagesData } = useQuery({
    queryKey: ['messages', 'default'],
    queryFn: () => api.chat.list('default'),
  });

  useEffect(() => {
    if (!agentsData) return;

    // Extract unique users from messages
    const users = new Set<string>();
    if (messagesData?.messages) {
      messagesData.messages.forEach((msg: any) => {
        // Add src if it's not an agent
        if (!agentsList?.agents.includes(msg.src)) {
          users.add(msg.src);
        }
        // Add dst if it's not an agent
        if (!agentsList?.agents.includes(msg.dst)) {
          users.add(msg.dst);
        }
      });
    }

    // Convert agents to nodes
    const agentNodes: Node[] = agentsData.map((agent, idx) => ({
      id: agent.id,
      data: {
        label: (
          <div style={{ padding: '10px' }}>
            <div style={{ fontWeight: 'bold' }}>🤖 {agent.id}</div>
            {agent.unreadCount > 0 && (
              <div style={{ fontSize: '0.75rem', color: '#f59e0b' }}>
                📬 {agent.unreadCount} unread
              </div>
            )}
            {agent.pendingCommitments > 0 && (
              <div style={{ fontSize: '0.75rem', color: '#6366f1' }}>
                ⏱ {agent.pendingCommitments} pending
              </div>
            )}
          </div>
        ),
      },
      position: { x: 250 * idx, y: 250 },
      style: {
        background: '#2a2a2a',
        color: '#fff',
        border: '1px solid #404040',
        borderRadius: '8px',
        cursor: 'pointer',
      },
    }));

    // Convert users to nodes
    const userNodes: Node[] = Array.from(users).map((userId, idx) => ({
      id: userId,
      data: {
        label: (
          <div style={{ padding: '10px' }}>
            <div style={{ fontWeight: 'bold' }}>👤 {userId}</div>
            <div style={{ fontSize: '0.75rem', color: '#6b7280' }}>user</div>
          </div>
        ),
      },
      position: { x: 250 * idx, y: 50 },
      style: {
        background: '#1e3a5f',
        color: '#fff',
        border: '1px solid #3b82f6',
        borderRadius: '8px',
      },
    }));

    setNodes([...userNodes, ...agentNodes]);
  }, [agentsData, messagesData, agentsList]);

  useEffect(() => {
    const unsubscribe = subscribe((event) => {
      if (event.type === 'message') {
        // Animate message edge
        const msg = event.data;
        const edgeId = `${msg.src}-${msg.dst}-${Date.now()}`;
        
        setEdges((prev) => [
          ...prev,
          {
            id: edgeId,
            source: msg.src,
            target: msg.dst,
            animated: true,
            style: { stroke: '#6366f1' },
          },
        ]);

        // Remove edge after 3 seconds
        setTimeout(() => {
          setEdges((prev) => prev.filter((e) => e.id !== edgeId));
        }, 3000);
      }
    });

    return unsubscribe;
  }, [subscribe]);

  const onNodeClick = (_event: React.MouseEvent, node: Node) => {
    navigate(`/agent/${node.id}`);
  };

  if (isLoading) {
    return <div className="loading">Loading agents...</div>;
  }

  return (
    <div>
      <div className="page-header">
        <h1 className="page-title">Society View</h1>
        <p className="page-description">
          Agent network visualization. Click an agent to inspect.
          {isConnected && ' 🟢 Live updates enabled'}
        </p>
      </div>

      <div style={{ height: '600px', background: '#1a1a1a', borderRadius: '8px' }}>
        <ReactFlow
          nodes={nodes}
          edges={edges}
          onNodeClick={onNodeClick}
          fitView
        >
          <Background />
        </ReactFlow>
      </div>
    </div>
  );
}

export default SocietyView;

