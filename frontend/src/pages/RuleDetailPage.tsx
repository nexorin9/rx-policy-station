import { Link, useParams } from 'react-router-dom';
import { Button } from '../components/Button';
import { Card } from '../components/Card';
import { EmptyState } from '../components/EmptyState';

export function RuleDetailPage() {
  const { ruleId } = useParams<{ ruleId: string }>();
  return (
    <Card
      title={`规则详情 · ${ruleId ?? '?'}`}
      extra={
        <Link to={`/rules/${ruleId}/edit`}>
          <Button size="small">编辑</Button>
        </Link>
      }
    >
      <EmptyState
        title="规则详情页（占位）"
        description="任务 12 / 32 起会实现结构化规则详情：规则体表达式、版本历史、签核依据、触发统计。"
      />
    </Card>
  );
}
