import { useEffect, useRef, useCallback, useState } from 'react';
import type { WebSocketEvent } from '../types';

type EventHandler = (event: WebSocketEvent) => void;

export function useWorkbenchWebSocket() {
  const ws = useRef<WebSocket | null>(null);
  const handlers = useRef<Set<EventHandler>>(new Set());
  const reconnectTimer = useRef<number>();
  const [isConnected, setIsConnected] = useState(false);

  const connect = useCallback(() => {
    if (ws.current?.readyState === WebSocket.OPEN) return;

    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const workspace = localStorage.getItem('workspaceId') || 'default';
    const wsUrl = `${protocol}//${window.location.host}/ws?workspace=${encodeURIComponent(workspace)}`;

    const socket = new WebSocket(wsUrl);

    socket.onopen = () => {
      console.log('WebSocket connected');
      setIsConnected(true);
      
      // Send ping every 30 seconds to keep connection alive
      const pingInterval = setInterval(() => {
        if (socket.readyState === WebSocket.OPEN) {
          socket.send(JSON.stringify({ type: 'ping' }));
        } else {
          clearInterval(pingInterval);
        }
      }, 30000);
    };

    socket.onmessage = (event) => {
      try {
        const data: WebSocketEvent = JSON.parse(event.data);
        handlers.current.forEach((handler) => handler(data));
      } catch (err) {
        console.error('Failed to parse WebSocket message:', err);
      }
    };

    socket.onerror = (error) => {
      console.error('WebSocket error:', error);
    };

    socket.onclose = () => {
      console.log('WebSocket disconnected');
      setIsConnected(false);
      ws.current = null;

      // Attempt to reconnect after 3 seconds
      reconnectTimer.current = window.setTimeout(() => {
        console.log('Attempting to reconnect...');
        connect();
      }, 3000);
    };

    ws.current = socket;
  }, []);

  const subscribe = useCallback((handler: EventHandler) => {
    handlers.current.add(handler);
    return () => {
      handlers.current.delete(handler);
    };
  }, []);

  const send = useCallback((data: any) => {
    if (ws.current?.readyState === WebSocket.OPEN) {
      ws.current.send(JSON.stringify(data));
    }
  }, []);

  useEffect(() => {
    connect();

    return () => {
      if (reconnectTimer.current) {
        clearTimeout(reconnectTimer.current);
      }
      if (ws.current) {
        ws.current.close();
      }
    };
  }, [connect]);

  return { subscribe, send, isConnected };
}

