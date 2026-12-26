import {
  DOMParser,
  XMLSerializer,
  type Document as XmlDocument,
  type Element as XmlElement,
} from '@xmldom/xmldom';

export function parse(bytes: Uint8Array): XmlDocument {
  const text = Buffer.from(bytes).toString('utf8');
  if (/<!DOCTYPE|<!ENTITY/i.test(text))
    throw new Error('External entities and document types are not supported');
  return new DOMParser({
    onError: (level, message) => {
      if (level !== 'warning') throw new Error(`Invalid Office XML: ${message}`);
    },
  }).parseFromString(text, 'application/xml');
}
export function elements(
  root: XmlDocument | XmlElement,
  namespace: string,
  name: string,
): XmlElement[] {
  return Array.from(root.getElementsByTagNameNS(namespace, name));
}
export function serialized(document: XmlDocument): Uint8Array {
  return Buffer.from(new XMLSerializer().serializeToString(document));
}

export function inlineTextNodes(paragraph: XmlElement, namespace: string): XmlElement[] {
  return elements(paragraph, namespace, 't').filter((node) => {
    let parent = node.parentNode;
    while (parent && parent !== paragraph) {
      if (
        parent.nodeType === 1 &&
        (parent as XmlElement).namespaceURI === namespace &&
        (parent as XmlElement).localName === 'p'
      )
        return false;
      parent = parent.parentNode;
    }
    return parent === paragraph;
  });
}
