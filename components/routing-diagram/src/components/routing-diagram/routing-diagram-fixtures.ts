export default [
  {
    name: 'paths',
    props: {
      paths: [
        {
          id: 'series',
          label: 'Series',
          input: 'Input 1',
          output: 'Output 1',
          nodes: [
            {
              id: 'a',
              name: 'Echo',
              marker: 'A',
            },
            {
              id: 'b',
              name: 'Echo',
              marker: 'B',
            },
          ],
        },
        {
          id: 'parallel',
          label: 'Parallel',
          input: 'Input 2',
          output: 'Output 2',
          parallel: true,
          nodes: [
            {
              id: 'a',
              name: 'Long modulated delay',
            },
            {
              id: 'b',
              name: 'Room',
            },
          ],
        },
        {
          id: 'thru',
          label: 'Direct',
          input: 'Input 3',
          output: 'Output 3',
          nodes: [],
        },
      ],
    },
  },
];
