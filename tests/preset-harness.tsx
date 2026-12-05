import {createRoot} from 'react-dom/client';
import {PresetEditor} from '../src/preset-editor';
import {Repository} from '../src/data/repository';
import '../src/style.css';
import '../src/controls.css';
import '../src/workbench.css';
const repository=new Repository('preset-browser-isolated');
createRoot(document.getElementById('preset-test-root')!).render(<PresetEditor repository={repository} onClose={()=>{document.getElementById('preset-test-root')!.textContent='已关闭';}}/>);
