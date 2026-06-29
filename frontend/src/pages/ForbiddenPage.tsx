import { Link } from 'react-router-dom';
import { Button } from '../components/Button';
import { Card } from '../components/Card';

export function ForbiddenPage() {
  return (
    <Card title="403 · 当前角色无权访问" style={{ maxWidth: 480, margin: '4rem auto' }}>
      <p style={{ color: '#6b7280', marginBottom: '1.5rem' }}>
        您的角色无法打开此页面。如需访问，请联系信息科在登录页切换角色（演示环境）。
      </p>
      <Link to="/rules">
        <Button>返回规则列表</Button>
      </Link>
    </Card>
  );
}
