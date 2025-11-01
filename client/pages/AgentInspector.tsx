import { useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../api/client';
import ProgramTab from '../components/AgentInspector/ProgramTab';
import BeliefsTab from '../components/AgentInspector/BeliefsTab';
import RulesTab from '../components/AgentInspector/RulesTab';
import CommitmentsTab from '../components/AgentInspector/CommitmentsTab';
import CapabilitiesTab from '../components/AgentInspector/CapabilitiesTab';
import OracleTab from '../components/AgentInspector/OracleTab';

type Tab = 'program' | 'beliefs' | 'rules' | 'commitments' | 'capabilities' | 'oracle';

function AgentInspector() {
  const { id } = useParams<{ id: string }>();
  const [activeTab, setActiveTab] = useState<Tab>('program');

  const { data: agent, isLoading } = useQuery({
    queryKey: ['agent', id],
    queryFn: () => api.agents.get(id!),
    enabled: !!id,
  });

  if (isLoading) {
    return <div className="loading">Loading agent...</div>;
  }

  if (!agent) {
    return <div>Agent not found</div>;
  }

  return (
    <div>
      <div className="page-header">
        <h1 className="page-title">Agent: {agent.id}</h1>
        <p className="page-description">
          Timegrain: {agent.timegrainMs}ms | 
          Pending: {agent.pendingCommitments} | 
          Unread: {agent.unreadCount}
        </p>
      </div>

      <div className="card">
        <div style={{ display: 'flex', gap: '0.5rem', marginBottom: '1.5rem', borderBottom: '1px solid var(--border)', paddingBottom: '0.5rem' }}>
          {(['program', 'beliefs', 'rules', 'commitments', 'capabilities', 'oracle'] as Tab[]).map((tab) => (
            <button
              key={tab}
              className={`button ${activeTab === tab ? '' : 'secondary'}`}
              onClick={() => setActiveTab(tab)}
              style={{ textTransform: 'capitalize' }}
            >
              {tab}
            </button>
          ))}
        </div>

        {activeTab === 'program' && <ProgramTab agentId={agent.id} programSource={agent.programSource} />}
        {activeTab === 'beliefs' && <BeliefsTab agentId={agent.id} />}
        {activeTab === 'rules' && <RulesTab agentId={agent.id} />}
        {activeTab === 'commitments' && <CommitmentsTab agentId={agent.id} />}
        {activeTab === 'capabilities' && <CapabilitiesTab agentId={agent.id} />}
        {activeTab === 'oracle' && <OracleTab agentId={agent.id} />}
      </div>
    </div>
  );
}

export default AgentInspector;

