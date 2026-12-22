<script lang="ts" module>
  export const title = 'Class roster';
  export const description =
    'A class roster with a sortable grade column and four students per page. The Name column is the row header (scope="row"). Bind sort state and reorder rows in a $derived expression.';
</script>

<script lang="ts">
  import { DataTable, Pagination, type TableSort } from '@lostgradient/cinder';

  type Student = {
    name: string;
    subject: string;
    grade: number;
  };

  const students: Student[] = [
    { name: 'Ada Lovelace', subject: 'Mathematics', grade: 98 },
    { name: 'Grace Hopper', subject: 'Computer Science', grade: 92 },
    { name: 'Alan Turing', subject: 'Cryptography', grade: 95 },
    { name: 'Margaret Hamilton', subject: 'Software Engineering', grade: 89 },
    { name: 'Katherine Johnson', subject: 'Mathematics', grade: 96 },
    { name: 'Barbara Liskov', subject: 'Computer Science', grade: 91 },
    { name: 'Mary Jackson', subject: 'Engineering', grade: 94 },
    { name: 'Evelyn Boyd Granville', subject: 'Mathematics', grade: 97 },
  ];

  const pageSize = 4;
  let currentPage = $state(1);
  const start = $derived((currentPage - 1) * pageSize);

  const columns = [
    { key: 'name' as const, label: 'Name', rowHeader: true },
    { key: 'subject' as const, label: 'Subject' },
    { key: 'grade' as const, label: 'Grade', sortable: true, align: 'end' as const },
  ];

  let sort: TableSort | undefined = $state();

  const sortedStudents = $derived.by(() => {
    if (!sort) return students;
    return students.toSorted((a, b) => {
      const key = sort!.column as keyof Student;
      const aValue = a[key];
      const bValue = b[key];
      const comparison =
        typeof aValue === 'number' && typeof bValue === 'number'
          ? aValue - bValue
          : String(aValue).localeCompare(String(bValue));
      return sort!.direction === 'ascending' ? comparison : -comparison;
    });
  });
  const visibleStudents = $derived(sortedStudents.slice(start, start + pageSize));
</script>

<DataTable caption="Spring semester roster" {columns} rows={visibleStudents} bind:sort fit />
<Pagination
  bind:currentPage
  totalPages={Math.ceil(students.length / pageSize)}
  totalCount={students.length}
  countLabel={(total) => `${start + 1}–${start + visibleStudents.length} of ${total}`}
/>
