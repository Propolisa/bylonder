import { mountProperties } from '../space_buttons/editor.js';
export function createUI(world,editor,history,systems,properties=[],files=[],rna){
  const context={world,editor,history,systems,properties,files,rna},views=new Set();
  const create=(host,id)=>{const {dock}=world,view=mountProperties(host,context,id,dock?.header(id),dock?.place(id));dock?.elementOf(id).addEventListener('editor-place',({detail})=>view.place(detail));views.add(view);return {refresh:view.refresh,context:view.context,dispose(){view.dispose();views.delete(view);}};};
  const primary=create(document.querySelector('#pane'),'properties');
  return {create,context:primary.context,refresh(){
    world.outliner?.refresh();for(const view of views)view.refresh();
  },dispose(){for(const view of views)view.dispose();views.clear();}};
}
