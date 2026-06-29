import { Link } from 'react-router-dom';
import { Button } from '../components/Button';
import { Card } from '../components/Card';

export function NotFoundPage() {
  return (
    <Card title="404 · 页面不存在" style={{ maxWidth: 480, margin: '4rem auto' }}>
      <p style={{ color: '#6b7280', marginBottom: '1.5rem' }}>
        找不到当前路径对应的页面。可能是链接拼写错误，或所在角色无权访问。
      </p>
      <Link to="/rules">
        <Button>返回规则列表</Button>
      </Link>
    </Card>
  );
}
