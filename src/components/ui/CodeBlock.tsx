import PrismLight from 'react-syntax-highlighter/dist/esm/prism-light';
import { vscDarkPlus } from 'react-syntax-highlighter/dist/esm/styles/prism';
import javascript from 'react-syntax-highlighter/dist/esm/languages/prism/javascript';
import typescript from 'react-syntax-highlighter/dist/esm/languages/prism/typescript';
import jsx from 'react-syntax-highlighter/dist/esm/languages/prism/jsx';
import tsx from 'react-syntax-highlighter/dist/esm/languages/prism/tsx';
import python from 'react-syntax-highlighter/dist/esm/languages/prism/python';
import bash from 'react-syntax-highlighter/dist/esm/languages/prism/bash';
import json from 'react-syntax-highlighter/dist/esm/languages/prism/json';
import sql from 'react-syntax-highlighter/dist/esm/languages/prism/sql';
import css from 'react-syntax-highlighter/dist/esm/languages/prism/css';
import markup from 'react-syntax-highlighter/dist/esm/languages/prism/markup';
import yaml from 'react-syntax-highlighter/dist/esm/languages/prism/yaml';
import go from 'react-syntax-highlighter/dist/esm/languages/prism/go';
import rust from 'react-syntax-highlighter/dist/esm/languages/prism/rust';
import java from 'react-syntax-highlighter/dist/esm/languages/prism/java';
import c from 'react-syntax-highlighter/dist/esm/languages/prism/c';
import cpp from 'react-syntax-highlighter/dist/esm/languages/prism/cpp';
import csharp from 'react-syntax-highlighter/dist/esm/languages/prism/csharp';
import php from 'react-syntax-highlighter/dist/esm/languages/prism/php';
import markdown from 'react-syntax-highlighter/dist/esm/languages/prism/markdown';
import diff from 'react-syntax-highlighter/dist/esm/languages/prism/diff';

PrismLight.registerLanguage('javascript', javascript);
PrismLight.registerLanguage('js', javascript);
PrismLight.registerLanguage('typescript', typescript);
PrismLight.registerLanguage('ts', typescript);
PrismLight.registerLanguage('jsx', jsx);
PrismLight.registerLanguage('tsx', tsx);
PrismLight.registerLanguage('python', python);
PrismLight.registerLanguage('py', python);
PrismLight.registerLanguage('bash', bash);
PrismLight.registerLanguage('sh', bash);
PrismLight.registerLanguage('shell', bash);
PrismLight.registerLanguage('json', json);
PrismLight.registerLanguage('sql', sql);
PrismLight.registerLanguage('css', css);
PrismLight.registerLanguage('markup', markup);
PrismLight.registerLanguage('html', markup);
PrismLight.registerLanguage('xml', markup);
PrismLight.registerLanguage('yaml', yaml);
PrismLight.registerLanguage('yml', yaml);
PrismLight.registerLanguage('go', go);
PrismLight.registerLanguage('rust', rust);
PrismLight.registerLanguage('rs', rust);
PrismLight.registerLanguage('java', java);
PrismLight.registerLanguage('c', c);
PrismLight.registerLanguage('cpp', cpp);
PrismLight.registerLanguage('csharp', csharp);
PrismLight.registerLanguage('cs', csharp);
PrismLight.registerLanguage('php', php);
PrismLight.registerLanguage('markdown', markdown);
PrismLight.registerLanguage('md', markdown);
PrismLight.registerLanguage('diff', diff);

interface CodeBlockProps {
  language: string;
  code: string;
}

export default function CodeBlock({ language, code }: CodeBlockProps) {
  return (
    <PrismLight
      style={vscDarkPlus as any}
      language={language.toLowerCase()}
      PreTag="div"
      customStyle={{
        margin: 0,
        padding: '1rem',
        background: '#1e1e1e',
      }}
    >
      {code}
    </PrismLight>
  );
}
