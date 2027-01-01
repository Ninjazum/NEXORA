// Use a normal same-origin navigation, preserving the selected screen.
document.addEventListener("click",event=>{
  const button=event.target.closest("[data-ui-lang]");
  if(!button)return;
  const url=new URL(location.href);
  url.searchParams.set("lang",document.documentElement.lang==="bg"?"en":"bg");
  location.assign(url);
});

// Localize recognized server status labels in the rendered view only.
if(document.documentElement.lang==="en"){
  fetch("/en-labels.json").then(res=>res.json()).then(labels=>{
    const phrase=/[А-Яа-яЍѝ]+(?:[ -][А-Яа-яЍѝ]+){0,24}/g;
    function label(node){
      if(!node.parentElement || !/[А-Яа-яЍѝ]/.test(node.data) ||
        node.parentElement.closest('input,textarea,code,script,style,[contenteditable],[data-private],[translate=no],.msg-user,.chat-user'))return;
      const systemLine=/^(?:Command center online |Portfolio Manager |Product Hunter |Вход в NEXORA|Паролата за NEXORA|Нов SaaS|Нов бизнес )/.test(node.data.trim());
      if(node.parentElement.closest("pre") && !systemLine)return;
      const keepValue=()=>{
        if(node.parentElement.tagName==="OPTION" && !node.parentElement.hasAttribute("value"))
          node.parentElement.value=node.parentElement.textContent;
      };
      // a whole known text reads better than its phrases
      const text=node.data.trim();
      if(Object.hasOwn(labels,text)){keepValue();node.data=node.data.replace(text,()=>labels[text]);return}
      const parts=node.data.match(phrase);
      if(!parts || !parts.every(k=>labels[k]) || (!systemLine && parts.every(k=>k.length<3)))return;
      const value=node.data.replace(phrase,k=>labels[k]);
      keepValue();
      if(value!==node.data)node.data=value;
    }
    function visit(node){
      if(node.nodeType===3)return label(node);
      const walker=document.createTreeWalker(node,NodeFilter.SHOW_TEXT);
      while(walker.nextNode())label(walker.currentNode);
    }
    visit(document.body);
    new MutationObserver(list=>{
      for(const change of list){
        if(change.type==="characterData")label(change.target);
        else change.addedNodes.forEach(visit);
      }
    }).observe(document.body,{subtree:true,childList:true,characterData:true});
  }).catch(()=>console.warn("Could not load translated status labels"));
}
