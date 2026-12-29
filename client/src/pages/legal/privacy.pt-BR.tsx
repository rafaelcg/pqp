import { Link } from "react-router-dom";
import type { LegalDocument } from "./document";

/**
 * Política de Privacidade em português do Brasil. Tradução de `privacy.en.tsx`;
 * veja as notas de registro em `terms.pt-BR.tsx`.
 *
 * VOCABULÁRIO DA LGPD — não afrouxe nenhum destes termos: eles têm definição
 * legal e trocar por sinônimo muda o que o documento diz.
 *
 *   controlador, operador, titular, tratamento, base legal, consentimento,
 *   legítimo interesse, encarregado, anonimização, incidente de segurança.
 *
 * Em particular, o inglês diz "the operator of pqp.gg is the controller" —
 * traduzir isso como &quot;o operador do pqp.gg&quot; diria o oposto, porque na
 * LGPD &quot;operador&quot; é quem trata dados <em>em nome do</em> controlador.
 * Por isso aqui está &quot;quem administra o pqp.gg&quot;.
 *
 * As citações de artigo (art. 7, V; arts. 15–21; Lei nº 13.709/2018) ficam
 * exatamente como estão no inglês, sem reformatar para &quot;art. 7º&quot;, para
 * que os dois documentos possam ser conferidos lado a lado.
 */
export const privacyPtBr: LegalDocument = {
  locale: "pt-BR",
  path: "/privacy",
  title: "Política de Privacidade · pqp",
  description:
    "Como o pqp.gg trata dados pessoais: o que a gente coleta, as bases legais, onde os dados são tratados, por quanto tempo ficam e os seus direitos sob a LGPD e a lei de proteção de dados do Reino Unido.",
  heading: "Política de Privacidade",
  updated: "28 de dezembro de 2026",
  sections: [
    {
      id: "intro",
      sourceRev: "64f3d4dc",
      body: (
        <>
          <p>
            Esta política explica quais dados pessoais o{" "}
            <strong>pqp.gg</strong> coleta, por quê, e o que você pode fazer a
            respeito. A gente tentou descrever o produto como ele funciona hoje,
            inclusive as partes que não estão prontas — onde um controle ainda
            não existe, a gente diz isso em vez de descrever um que não foi
            construído.
          </p>
          <p>
            Se você hospeda o pqp por conta própria, você é o controlador da sua
            instância. Este documento ainda descreve o que o software guarda,
            para você escrever a sua própria política a partir dele.
          </p>
        </>
      ),
    },
    {
      id: "controller",
      sourceRev: "39237263",
      heading: "Quem responde pelos seus dados",
      body: (
        <p>
          <strong>Quem administra o pqp.gg</strong> é o controlador: uma pessoa
          no Reino Unido, tocando isso como projeto pessoal e não como empresa.
          Não existe equipe de privacidade e não existe encarregado nomeado —
          nomear um seria encenação em um projeto deste tamanho. A mesma pessoa
          que escreveu o código responde as perguntas de proteção de dados, e
          existe um endereço para isso: <strong>contato@pqp.gg</strong>. Onde
          esta política mandar escrever para a gente, é esse o endereço e é essa
          a pessoa que lê.
        </p>
      ),
    },
    {
      id: "which-law",
      sourceRev: "51dc4b4a",
      heading: "Qual lei se aplica",
      body: (
        <>
          <p>
            Esta política é escrita com base na{" "}
            <strong>
              Lei Geral de Proteção de Dados (Lei nº 13.709/2018, LGPD)
            </strong>
            , porque é a lei que cobre a maior parte das pessoas que usam o
            pqp.gg. Como quem administra está no Reino Unido,{" "}
            <strong>
              a lei de proteção de dados do Reino Unido — o UK GDPR e o Data
              Protection Act 2018 — também se aplica
            </strong>
            .
          </p>
          <p>
            A gente não vai manter duas listas dizendo quase a mesma coisa. Os
            direitos descritos abaixo valem para <em>todo mundo</em>, seja qual
            for das duas leis que te dê esse direito, e quando uma te dá algo
            que a outra não dá, você recebe.
          </p>
        </>
      ),
    },
    {
      id: "age",
      sourceRev: "5290c562",
      heading: "Idade",
      body: (
        <>
          <p>
            O pqp.gg é para pessoas de <strong>18 anos ou mais</strong>. A gente
            não trata, de forma consciente, dados pessoais de crianças ou
            adolescentes. Se você acha que um menor de idade está usando o
            pqp.gg, avise em <strong>contato@pqp.gg</strong> e a gente encerra a
            conta e apaga os dados. Veja os{" "}
            <Link to="/terms">Termos de Uso</Link> para a regra de quem pode
            usar.
          </p>
          <p>
            <strong>Como a gente pergunta, e o que guarda.</strong> Na primeira
            vez que você usa o app depois de entrar, a gente pede a sua{" "}
            <strong>data de nascimento</strong> — dia, mês e ano — e você só
            pode responder uma vez. O servidor calcula se você já tem 18 anos.{" "}
            <strong>Se tiver, a gente não guarda a data</strong>: a sua conta
            guarda a resposta sim-ou-não e o momento em que você respondeu, e a
            data em si nunca é gravada no nosso banco de dados. Se a resposta
            for que você tem menos de 18 anos, a conta fica bloqueada de usar o
            pqp.gg e aí a gente guarda a data que você informou, porque é o
            registro sobre o qual um recurso teria que ser decidido. Tanto a
            resposta quanto a data, quando existe, ficam na sua conta, então
            excluir a conta apaga as duas.
          </p>
          <p>
            Isso é uma <strong>autodeclaração que a gente faz valer</strong>,
            não verificação de idade. A gente não pede documento e não usa
            serviço de comprovação de idade, porque isso significaria guardar
            muito mais dado pessoal sobre você do que uma regra de 18+ precisa.
            Uma conta bloqueada por essa checagem ainda pode baixar os seus
            dados e se excluir: os seus direitos não dependem de você ser
            bem-vindo.
          </p>
        </>
      ),
    },
    {
      id: "what-we-collect",
      sourceRev: "2eceb48b",
      heading: "O que a gente coleta",
      body: (
        <>
          <p>
            <strong>Conta e perfil.</strong> O login é feito pelo{" "}
            <a href="https://clerk.com" target="_blank" rel="noreferrer">
              Clerk
            </a>
            , um provedor de identidade terceirizado.{" "}
            <strong>
              O Clerk guarda o seu e-mail e as suas credenciais de login. A
              gente não copia isso para o nosso banco de dados
            </strong>{" "}
            — embora nada impeça você de digitar o e-mail em algum campo, como o
            nome de exibição ou uma mensagem, e, se fizer isso, ele fica
            guardado como qualquer outro texto que você escreve. O que a gente
            guarda do nosso lado é: um identificador de usuário do Clerk, o seu
            nome de exibição, a sua tag <code>name#1234</code>, um{" "}
            <code>@handle</code> público opcional se você tiver reivindicado um,
            a URL de um avatar, um banner de perfil opcional, os <em>domínios</em> dos seus e-mails verificados (por
            exemplo <code>empresa.com.br</code>, usado para entrar em servidores
            por domínio de empresa — nunca a caixa de e-mail em si), a sua
            configuração de privacidade de DM, e quando a conta foi criada. Se
            o link que trouxe você ao pqp.gg pela primeira vez veio com
            parâmetros de campanha (<code>utm_source</code>,{" "}
            <code>utm_medium</code>, <code>utm_campaign</code>,{" "}
            <code>gclid</code> ou <code>ref</code>), esses valores e a página
            em que você chegou são salvos na conta uma vez, no cadastro, e
            nunca mais alterados, para a gente saber quais links trazem gente
            pra cá. Isso não usa cookie nem terceiro (veja o{" "}
            <Link to="/cookies">Aviso de cookies</Link>) e só é lido como
            contagem por campanha, nunca como lista de pessoas.
          </p>
          <p>
            <strong>Conteúdo que você publica.</strong> Texto das mensagens,
            horários, edições, mensagens fixadas, respostas, @menções e reações
            com emoji. As mensagens são guardadas para o histórico funcionar
            quando você recarrega e para os outros membros do canal conseguirem
            ler. A gente também guarda um marcador de &quot;última leitura&quot;
            por canal, para o contador de não lidas funcionar.
          </p>
          <p>
            <strong>Comunidades.</strong> Servidores que você cria ou em que
            entra, nomes e tópicos dos canais, o seu cargo (dono / admin /
            membro), códigos de convite que você cria, e banimentos — incluindo
            o motivo em texto livre que um moderador digitou.
          </p>
          <p>
            <strong>Perfil público.</strong> Se você reivindica um{" "}
            <code>@handle</code> único, a gente publica uma página enxuta em{" "}
            <code>pqp.gg/@esse-handle</code> que qualquer pessoa na internet
            abre sem entrar: nome de exibição, avatar, banner opcional, mês de
            entrada (não o dia), selos de comunidades públicas, depoimentos
            aprovados, e qualquer conta de jogo que você marcou como pública.
            Não entra o seu id, a sua tag <code>name#1234</code>, o e-mail
            nem se você está online. Uma comunidade listada pode ter um cartaz
            parecido em <code>pqp.gg/c/slug</code>: nome, tagline, fotos,
            quantidade de membros, nunca a lista de membros. Os desenroladores
            (WhatsApp, Twitter e o resto) recebem tags Open Graph no edge para
            o cartão não ser um SPA em branco.
          </p>
          <p>
            <strong>Contas de jogo.</strong> Steam, Battle.net e Twitch são
            opcionais. Ligar uma não é um segundo login. A gente guarda o
            provedor, o id da pessoa naquele provedor, o nome e a foto que
            eles mandaram, uma URL de perfil opcional, a visibilidade que você
            escolheu e quando ligou. Os tokens de acesso são usados uma vez para
            saber quem você é e depois descartados. A visibilidade padrão é
            quem já divide um servidor ou uma amizade com você.{" "}
            <strong>Pública</strong> também coloca isso na página pública,
            inclusive uma URL de perfil Steam se você optar. Desconectar apaga
            a linha.
          </p>
          <p>
            <strong>Depoimentos.</strong> Um amigo pode escrever um recado curto
            para o seu perfil. Não fica público até você aprovar. A página
            pública mostra os seis mais novos aprovados como nome, foto e
            (só se a pessoa tiver reivindicado um) o handle — sem id nem tag.
            Apagar a sua conta tira os recados que você escreveu das páginas de
            outras pessoas, e tira os recados da sua.
          </p>
          <p>
            <strong>Arquivos e imagens.</strong> Quando os anexos de arquivo
            estão ligados, a gente guarda o nome do arquivo, o tipo, o tamanho e
            as dimensões no nosso banco de dados, e o arquivo em si em
            armazenamento de objetos compatível com S3. Os anexos estão{" "}
            <strong>ligados</strong> no pqp.gg hoje. Um banner de perfil usa o
            mesmo armazenamento. GIFs escolhidos na busca de GIF são guardados
            como um link para o provedor do GIF, não como cópia. Uma imagem
            recém-enviada num canal, ou publicada no Baú de uma comunidade, é
            checada por um serviço automático de segurança de imagem antes de
            aparecer para qualquer outra pessoa (a varredura de imagem está
            ligada no pqp.gg hoje). Um match pode derrubar o
            arquivo sem uma pessoa ler. Isso é uma checagem do arquivo, não uma
            decisão sobre você como pessoa. Arquivos de vídeo, áudio e PDF, avatares e banners não são varridos hoje. A exceção são quadros de vídeos publicados em músicas públicas da Jam: veja &quot;Jam&quot;.
          </p>
          <p>
            <strong>Watch parties.</strong> Uma watch party é uma transmissão,
            e a gente grava. A gravação tem o que o público recebe: a tela
            compartilhada e o som dela, a câmera de quem apresenta se estiver
            ligada, e a voz de quem apresenta e dos convidados que essa pessoa
            coloca no ar, enquanto estão no ar. Não tem o público, nem a voz de outras pessoas
            na sala que não estão no ar. A gente também pode ligar uma opção que
            salva o microfone de quem apresenta como um arquivo de áudio
            separado, ao lado da transmissão. Junto com cada gravação a gente
            guarda o canal e quando ela começou e terminou. Em algumas
            transmissões a gente também guarda qual conta estava apresentando.
            Esse registro continua depois que os arquivos são apagados. Enquanto a transmissão está no ar, a gente também anota
            quais contas estão assistindo, para contar o público, e apaga cada
            anotação mais ou menos um dia depois da última vez que aquela pessoa
            foi vista assistindo. Os arquivos ficam no Cloudflare R2, na região leste da
            América do Norte. Quem pode ver, e por quanto tempo, está em
            &quot;Chamadas de voz&quot; e em &quot;Por quanto tempo a gente
            guarda cada coisa&quot;.
          </p>
          <p>
            <strong>Lista de espera da watch party.</strong> Se você entra na
            lista de espera da watch party, a gente guarda a sua resposta: o
            servidor a que ela se refere (se tiver), se você pediu como alguém
            que administra aquele servidor ou como espectador, o tamanho de
            público que você escolheu, um recado curto opcional, um nome
            opcional na Twitch ou na Kick, e se o pedido foi aprovado.
          </p>
          <p>
            <strong>O seu país.</strong> O pqp.gg roda servidores de voz em mais
            de uma região. Então, quando o app se conecta ao nosso servidor, a
            gente guarda na sua conta o código de duas letras do país de onde
            vem a conexão (por exemplo <code>BR</code>) e quando viu isso. O
            código vem da Cloudflare, por onde a conexão passa no caminho até a
            gente. A gente nunca guarda o seu endereço IP nem a sua cidade para
            isso. Ele só serve para escolher onde rodam as chamadas de voz de um
            servidor: veja &quot;Chamadas de voz&quot;.
          </p>
          <p>
            <strong>Qual app você usa.</strong> Quando o app se conecta, a
            gente lê o user agent do seu navegador e guarda na sua conta só um
            resumo curto: se você está na web, no app de desktop, no app do
            iPhone ou no app do Android, a versão do nosso app quando ele
            informa, a família do seu sistema operacional (por exemplo Windows
            ou macOS) e a família do seu navegador (por exemplo Chrome ou
            Firefox), e quando a gente viu isso pela última vez. A gente não
            guarda o user agent em si, o seu endereço IP, o modelo do seu
            aparelho nem números de versão do seu navegador ou do sistema. Só
            quem opera esta instância pode ler, para descobrir por que uma
            chamada ou um compartilhamento de tela não funciona para você. Não
            aparece para outros membros nem no seu perfil. A gente apaga 90
            dias depois de ver esse app pela última vez, e quando você apaga a
            sua conta.
          </p>
          <p>
            <strong>Notificações push.</strong> Se você liga as notificações
            push, a gente guarda o que o seu navegador ou celular entrega para
            ser alcançado: um endereço de push web e as chaves públicas dele, ou
            um token de dispositivo da Apple ou do Google. A gente apaga isso
            quando o serviço de push avisa que não funciona mais, e quando você
            exclui a sua conta. Um push pode trazer o
            nome do servidor, do canal, de quem escreveu ou de quem está ligando,
            ou o título de um evento. Nunca traz o texto de uma mensagem.
          </p>
          <p>
            <strong>Configurações.</strong> Preferências de notificação, tema,
            entrar mudo e volumes de áudio são salvos na sua conta para
            acompanhar você entre dispositivos, e espelhados no armazenamento
            local do seu navegador. Veja o{" "}
            <Link to="/cookies">Aviso de cookies</Link>. O idioma que você
            escolhe também é salvo na conta, mas só para definir o idioma das
            notificações push. Elas existem em inglês e em português, então quem
            escolhe espanhol fica salvo como inglês. Isso não muda o idioma nos
            seus outros dispositivos.
          </p>
          <p>
            <strong>Registros de moderação.</strong> Donos e admins de servidor
            têm um log de auditoria das ações administrativas no servidor deles
            — quem expulsou, baniu, mudou um cargo, apagou a mensagem de outra
            pessoa, renomeou um canal ou exportou o servidor. Ele registra quem
            agiu, a ação, o id do alvo, um motivo opcional e o valor anterior do
            que mudou. Ele não registra o texto das mensagens, com uma exceção:
            quando o AutoMod bloqueia uma mensagem, a entrada registra o canal,
            a regra e a palavra, o link ou o trecho que bateu. Ela não guarda o
            resto da mensagem.
          </p>
          <p>
            <strong>Alertas do AutoMod.</strong> Se a equipe de um servidor
            ligou o AutoMod e escolheu um canal de alertas, quando o AutoMod
            bloqueia uma mensagem ele posta um card nesse canal, no máximo um
            card para o mesmo membro naquele servidor a cada 10 segundos. Uma
            mensagem bloqueada dentro desse intervalo não ganha card próprio. O card
            mostra a regra, o nome e a tag do membro, o canal, o trecho que
            bateu e o texto da mensagem bloqueada (até os primeiros 1.024
            caracteres). A mensagem bloqueada em si não é postada onde foi
            enviada. O card fica guardado como uma mensagem comum no canal de
            alertas. Quem consegue ler esse canal consegue ler o card, e a
            janela de retenção de mensagens daquele servidor vale para ele. O
            AutoMod é o autor do card, então excluir a sua conta não o remove.
            A entrada no log de auditoria é escrita para toda mensagem
            bloqueada, inclusive as que não ganham card.
          </p>
          <p>
            <strong>Prévias de link.</strong> Quando você publica um link, o
            nosso servidor busca aquela página uma vez para ler as tags de
            prévia e guarda em cache o título, a descrição, o nome do site e a
            imagem de prévia associados à URL. Esse cache é indexado só pela URL
            — ele não registra quem publicou.
          </p>
          <p>
            <strong>Feedback e avaliações de chamada.</strong> Se você manda um
            feedback pelas configurações, a gente guarda o texto, a sua conta, o
            user agent do seu navegador e onde você estava quando escreveu: a
            plataforma, a versão do app, a página do app, o seu idioma, o
            tamanho da janela, se você estava numa chamada e como ela estava
            conectada, e o id de sessão do relatório de erros descrito em
            &quot;Relatório de erros&quot;. Se você avalia uma chamada, a gente
            guarda a nota, um comentário opcional, o canal, quanto tempo a
            chamada durou, quantas pessoas estavam nela, qual caminho ela usou e
            se alguém compartilhou a tela.
          </p>
          <p>
            <strong>Atividade e primeiros passos.</strong> A gente guarda dois
            registros pequenos por conta, para as nossas próprias contagens. O
            primeiro são os dias em que a sua conta esteve ativa: uma linha por
            dia, no horário de São Paulo, em que o app se conectou ao nosso
            servidor ou você fez alguma coisa nele, como mandar mensagem,
            reagir ou entrar numa chamada ou numa watch party. Ele guarda só o
            dia, não o que você fez nem por quanto tempo. O segundo é o
            momento dos seus primeiros passos: quando a conta foi criada, e a
            primeira vez que você passou pela verificação de idade, reivindicou
            um handle, entrou num servidor, mandou uma mensagem, entrou numa
            sala de voz ou apresentou uma watch party. O operador usa isso para
            contar as contas ativas por dia, semana e mês, se quem se cadastra
            volta, e até onde as contas novas chegam. Os relatórios que o
            operador lê têm contagens, não nomes. Os dois registros são apagados junto com a sua conta. A exportação de dados
            inclui os dias, mas ainda não os primeiros passos.
          </p>
          <p>
            <strong>Retrospectiva.</strong> Por conta e por dia, no horário de
            São Paulo, a gente também conta quanto tempo você passou em chamadas
            com pelo menos mais uma pessoa, quanto desse tempo o seu microfone
            ficou aberto, quanto tempo você compartilhou a tela, quanto disso
            foi com o seu microfone fechado, e quantas músicas você pôs na fila
            de uma chamada. A gente também guarda a lista das watch parties que
            você assistiu. A gente não registra quem estava na chamada com você,
            nem nada do que foi dito.
          </p>
          <p>
            A sua retrospectiva é montada quando você abre. Ela usa essas
            contagens, os dias em que a sua conta esteve ativa e o que a sua
            conta já tem: as mensagens que você escreveu, quantas mensagens você
            e cada pessoa com quem conversa a dois mandaram um para o outro, as
            suas reações, os seus servidores e as watch parties que você
            apresentou. Para escolher o gênero, ela compara o seu tempo em
            chamadas e as músicas que você pôs na fila com o nível que uma em
            cada dez contas alcança, um número que não identifica ninguém. Na
            primeira vez que você abre depois que o ano acaba, a gente guarda o
            resultado: números, a reação que você mais usou e os identificadores
            internos das pessoas, dos servidores, dos canais e das watch parties
            que aparecem nele, nunca um nome nem o texto de uma mensagem. Só
            você pode abrir. As contagens do microfone não aparecem nela. A
            gente usa essas para entender como as chamadas são usadas.
          </p>
          <p>
            Dá para desligar isso em Configurações, na seção Privacidade.
            Desligar apaga o resultado guardado e interrompe essas contagens e a
            lista de watch parties. Os dias em que a sua conta esteve ativa continuam
            sendo registrados, para as contagens descritas acima. O que já foi
            contado fica guardado até você excluir a conta, caso você queira
            ligar de novo. A exportação de dados inclui tudo isso.
          </p>
          <p>
            <strong>Técnicos.</strong> Logs de aplicação com erros e eventos de
            conexão. A maioria das linhas de log registra um número de conexão e
            um id de usuário, não o seu endereço IP. Algumas registram mais:
            quando você entra no app de desktop pelo navegador, essa linha de log
            guarda o seu endereço IP e o user agent do seu navegador. Os logs do
            nosso servidor de API são enviados ao Grafana Cloud, da Grafana
            Labs, e ficam lá por 14 dias. O servidor de API também guarda a
            própria cópia dos logs recentes, até 100 MB por serviço, o que no
            nosso volume cobre vários meses. O seu endereço IP também é lido em
            memória para aplicar limites de uso. Ele não é gravado assim no nosso banco de dados. O único rastro é a contagem de toques do jam.pqp.gg, que guarda um hash com chave por algumas horas: veja &quot;Jam&quot;.
          </p>

          <h3>Analytics do site</h3>
          <p>
            As páginas institucionais e o app usam o{" "}
            <strong>Cloudflare Web Analytics</strong> para a gente saber se
            alguém está chegando e se o site está rápido o suficiente para usar.
            Ele é sem cookie: não guarda nada no seu dispositivo e não usa
            identificador persistente, então não consegue reconhecer você em uma
            visita futura nem seguir você para outro site.
          </p>
          <p>
            O que ele registra é o endereço da página, a página que trouxe você,
            o seu país, o seu navegador e tipo de dispositivo, e a velocidade de
            carregamento das páginas. Isso é medição agregada de tráfego, não
            perfil — não tem como a gente procurar uma pessoa específica ali, e
            isso nunca é cruzado com a sua conta.
          </p>
          <p>
            O script é injetado pela Cloudflare na borda, e não empacotado
            dentro do app, então você não vai encontrar ele no nosso
            código-fonte. Bloquear com uma extensão de navegador não quebra
            nada.
          </p>
          <p>
            As mesmas páginas também carregam o <strong>Umami</strong>,
            rodado pelos criadores dele como Umami Cloud, com a mesma
            finalidade: contar visitas e ver em quais páginas as pessoas chegam.
            Ele também é sem cookie, não guarda nada no seu dispositivo e não
            usa identificador persistente. Registra o endereço da página, a
            página que trouxe você, e o seu país, navegador e tipo de
            dispositivo, tudo de forma agregada. Ele também conta
            alguns passos nomeados, como tocar num botão de cadastro de uma
            página de divulgação ou, dentro do app, passar pela verificação de
            idade ou criar um servidor, como um nome e alguns
            rótulos (como quanto tempo um passo levou), nunca um id. Ele nunca
            vê a sua conta, e bloquear ele também não quebra nada. Em qual
            região o Umami Cloud guarda os dados depende de como a conta dele
            está configurada, e esta política não promete nenhuma.
          </p>
          <p>
            São dois porque respondem perguntas um pouco diferentes, e nenhum
            dos dois te custa nada por medir. Se isso mudar, este parágrafo muda
            junto.
          </p>

          <h3>Relatório de erros</h3>
          <p>
            O app web no pqp.gg usa o <strong>Grafana Faro</strong>, da Grafana
            Labs, para avisar a gente quando algo quebra, para a gente
            consertar. Ele envia relatórios para o coletor da Grafana em São
            Paulo. Um relatório tem o endereço da página, a mensagem de erro e
            onde no nosso código ela aconteceu, mensagens que o app escreve no
            console do navegador nos níveis info, aviso e erro, avisos de
            qualquer coisa que o navegador bloqueou pela política de segurança
            do site, medições de velocidade da página, os endereços e tempos das requisições que o
            app faz, e o seu navegador e sistema operacional.
          </p>
          <p>
            Ele leva um id de sessão aleatório, guardado no armazenamento de
            sessão do seu navegador e trocado depois de 15 minutos parado ou de
            quatro horas. O nosso código nunca diz a ele quem você é: nem nome,
            nem e-mail, nem id de conta. Se você manda um feedback pelo app, o
            feedback leva esse id de sessão, para a gente achar os relatórios
            daquele momento. Mas os endereços das requisições que o app faz vão no
            relatório por inteiro, com a query string, e alguns têm ids. O link
            que o app usa para buscar a transmissão de uma watch party leva um
            token que contém o id da sua conta. Então um relatório sobre essas
            requisições pode identificar a sua conta para a Grafana, mesmo que
            o nosso código nunca diga ao Faro quem você é. A Grafana também
            recebe o endereço IP de cada relatório, como qualquer servidor, e
            pode deduzir uma localização aproximada a partir dele. Se ela faz
            isso é uma configuração do lado da Grafana. O Faro não define
            cookie, e não registra cliques, teclas nem a tela. Ele só liga quando a
            compilação recebe o endereço do nosso coletor, e só a compilação
            hospedada do pqp.gg recebe, então uma cópia self-hosted não manda
            nada para a gente.
          </p>

          <h3>Medição de publicidade</h3>
          <p>
            O pqp.gg compra um pouco de publicidade, e carrega a{" "}
            <strong>tag do Google Ads</strong> para a gente saber se um anúncio
            produziu uma conta e não só um clique. Tirando os cookies de login
            que o Clerk precisa para manter você conectado, essa é a única coisa
            no site que não é sem cookie, e a gente prefere dizer isso na cara
            do que esconder. A tag do Google carrega em toda página do pqp.gg. Ela dá
            a todo visitante um cookie de origem própria no domínio pqp.gg,{" "}
            <code>_gcl_au</code>, com um identificador aleatório, e quando a sua
            visita veio de um anúncio ela registra isso em outros cookies com
            nomes começando em <code>_gcl_</code>.
          </p>
          <p>
            Cada vez que você carrega uma página, a tag informa a visualização
            ao Google: o endereço e o título da página, o tamanho da sua tela, o
            seu navegador e sistema operacional, e o identificador do cookie{" "}
            <code>_gcl_au</code>. O Google também vê o seu endereço IP, que é o
            que qualquer script de terceiro vê. Parte desses envios vai para os
            endereços que o Google Ads usa para montar públicos de remarketing.
            O nosso código configura a tag do jeito comum e não desliga a
            personalização de anúncios, então o Google pode incluir a sua
            visita numa lista de público da nossa conta de anúncios, e os
            nossos anúncios podem voltar a aparecer para você.
          </p>
          <p>
            Quando uma conta é criada, o nosso código envia à tag mais um
            evento: que houve um cadastro. Ele é endereçado à nossa conta de
            anúncios e não leva mais nada, então não tem nome, e-mail nem id de
            usuário. Essas são as duas únicas coisas que o nosso código envia:
            uma visualização de página a cada carregamento e esse evento de
            cadastro. Se você chegou por um anúncio, a gente também guarda o{" "}
            <code>gclid</code> na conta uma vez, junto com os outros parâmetros
            de campanha. O nosso código não usa conversões otimizadas (enhanced
            conversions), o recurso do Google Ads que envia um e-mail com hash
            junto com a conversão, e não envia e-mail nenhum. A tag é um script
            do próprio Google, então o que o Google faz com o que recebe, dentro
            das configurações da nossa conta de anúncios, é o Google que tem de
            descrever.
          </p>
          <p>
            O Google é um terceiro aqui e trata o que recebe, inclusive o seu
            endereço IP, sob os termos dele. Bloquear a tag com uma extensão de
            navegador, ou bloquear os cookies <code>_gcl_</code> dela, não
            quebra nada: o produto funciona exatamente igual e o cadastro
            simplesmente não é contado. Você também pode desligar a
            personalização de anúncios nas configurações de anúncios da sua
            conta Google, em <code>adssettings.google.com</code>.
          </p>
          <p>
            Isso vale para o pqp.gg hospedado e para mais nada. A tag é
            adicionada na hora de compilar, e só quando a compilação recebe o id
            da nossa conta de publicidade. Uma cópia self-hosted do pqp não
            contata nenhum servidor de publicidade do Google e não define nenhum
            cookie do Google.
          </p>
        </>
      ),
    },
    {
      id: "what-we-dont-do",
      sourceRev: "8b6a1646",
      heading: "O que a gente não faz",
      body: (
        <ul>
          <li>
            <strong>Sem perfil sobre você da nossa parte.</strong> Não tem
            gravador de sessão: nada grava como você usa o site nem o que você
            digita. (Uma tela que você compartilha numa watch party é gravada,
            porque é uma transmissão. Veja &quot;Chamadas de voz&quot;.) Os
            relatórios de erro descritos em &quot;O que a gente coleta&quot;
            levam um id de sessão aleatório, e o nosso código nunca liga a sua
            conta a eles. Um endereço de requisição dentro de um relatório
            ainda pode ter o id da sua conta, como está descrito ali, e o
            feedback que você manda leva o id de sessão. As duas
            ferramentas de analytics descritas ali contam visitas e não
            conseguem identificar visitantes. A exceção é a tag do Google Ads,
            descrita no mesmo lugar: ela dá um identificador a todo visitante e
            informa as visualizações de página ao Google, que pode usar isso
            para públicos de publicidade.
          </li>
          <li>
            <strong>Sem venda de dados.</strong> A gente anuncia, sim, e conta
            quantos cadastros a publicidade produziu, pela tag do Google Ads
            acima. O nosso código não entrega dado de conta nenhum para o Google, e a
            gente não vende nem aluga dados pessoais.
          </li>
          <li>
            <strong>Sem fingerprinting de dispositivo, e a gente nunca pede a sua localização.</strong>{" "}
            O nosso código não sonda o seu dispositivo atrás de uma impressão
            digital, e nunca pede a sua localização ao navegador ou ao celular.
            As ferramentas de analytics descritas em &quot;O que a gente
            coleta&quot; deduzem o seu país pelo endereço IP, para contagens
            agregadas. O nosso servidor também guarda na sua conta o país da sua
            conexão, em duas letras, para escolher onde rodam as chamadas de
            voz. A sua conta não guarda nada mais preciso que um país. Fora dos
            nossos sistemas, os terceiros listados abaixo veem o seu endereço
            IP, e o que eles deduzem dele é assunto deles, como está descrito
            para a Grafana em &quot;Relatório de erros&quot;.
          </li>
          <li>
            <strong>Sem gravação de chamadas comuns.</strong> Uma chamada em DM
            ou em canal de voz não é gravada nem armazenada pela gente, em
            nenhum dos dois caminhos. As watch parties são a exceção: são
            transmissões, e a gente grava. Veja abaixo.
          </li>
          <li>
            <strong>Sem endereço IP na nossa base.</strong> Não existe coluna de
            endereço IP na API do pqp.gg. Algumas linhas de log guardam um
            endereço IP, como está em &quot;O que a gente coleta&quot;. Os
            terceiros listados abaixo ainda veem o seu IP quando o seu navegador
            fala com eles. O botão de download
            do Android no pqp.gg também manda uma contagem para o painel de
            operação, que limita essa contagem por IP por um minuto.
          </li>
          <li>
            <strong>Sem decisão automatizada sobre você como pessoa.</strong>{" "}
            Nada aqui traça o seu perfil nem decide se você pode ficar com a
            conta. Moderação de pessoas é feita por uma pessoa. Um arquivo pode
            ser derrubado ou sinalizado pela checagem de imagem antes de uma
            pessoa ver, e uma mensagem ou um nome pode ser recusado pelo filtro
            de texto embutido (uma opção, desligada a não ser que seja ligada
            para um servidor ou pelo pqp; uma lista de ofensas discriminatórias
            e ameaças, comparada com o próprio texto, e nunca aplicada a
            mensagens diretas ou de grupo). Isso são checagens do conteúdo, não
            de você.
          </li>
        </ul>
      ),
    },
    {
      id: "voice",
      sourceRev: "5dc48867",
      heading: "Chamadas de voz",
      body: (
        <>
          <p>
            A voz e o vídeo no pqp.gg pegam um de dois caminhos. No caminho
            direto, o áudio e o vídeo de tela vão{" "}
            <strong>direto do seu dispositivo para as outras pessoas</strong> do
            canal, por WebRTC, criptografados pelo navegador (DTLS-SRTP), e não
            passam por servidor nenhum nosso. No caminho repassado, eles são
            repassados por um{" "}
            <strong>servidor de mídia que a gente mesmo roda</strong>. São três:
            em São Paulo, no Brasil, em Miami, nos Estados Unidos, e em Londres,
            no Reino Unido. A chamada começa no caminho que as nossas regras
            escolhem, e uma chamada num servidor pode passar do caminho direto
            para o repassado enquanto está acontecendo.
          </p>
          <p>Onde a chamada começa:</p>
          <ul>
            <li>
              Chamada em DM ou em grupo de DM é sempre direta entre as pessoas
              que estão nela, e nunca muda de caminho.
            </li>
            <li>
              Canal de voz em servidor com menos de 10 membros começa direto entre
              as pessoas que estão nele.
            </li>
            <li>
              Canal de voz em servidor com 10 membros ou mais começa no servidor
              de mídia.
            </li>
            <li>
              Canal de voz em comunidade também passa, seja qual for o tamanho.
              Comunidade aqui é servidor que ganhou endereço público em{" "}
              <strong>pqp.gg/c/…</strong>, esteja ele no diretório público ou
              não. O endereço é o que deixa qualquer um entrar, então é ele que
              a gente trata como sinal de sala que pode encher.
            </li>
            <li>
              Canal de watch party, onde as watch parties estão ligadas, usa o
              servidor de mídia seja qual for o tamanho do servidor, porque é
              lá que a transmissão é feita.
            </li>
            <li>
              Quem pode gerenciar os canais do servidor, normalmente o dono e os
              admins, pode fixar o caminho por canal, em{" "}
              <strong>Tamanho da sala de voz</strong> nas configurações do
              canal, e essa escolha vale no lugar das regras acima. Quem entra
              não muda de caminho um canal fixado em direto.
            </li>
          </ul>
          <p>
            <strong>Uma chamada pode mudar de caminho enquanto acontece.</strong>{" "}
            Um canal de voz de servidor que começou direto passa para o servidor
            de mídia quando entra a quarta pessoa, ou quando alguém liga uma
            câmera ou começa uma transmissão de tela que uma chamada direta não
            aguenta. Todo mundo na chamada é avisado e os apps reconectam ao
            servidor de mídia. A gente só muda a chamada de caminho se o
            servidor de mídia tem espaço para ela. Se não tem, a chamada
            continua direta e a câmera ou a transmissão de tela é recusada.
            Quem está num app que não consegue acompanhar a mudança sai da
            chamada e pode entrar de novo. Uma chamada que mudou fica no
            servidor de mídia até a sala esvaziar. Ela nunca volta. Chamada em
            DM ou em grupo de DM nunca muda de caminho. Desde o momento em que
            a chamada muda, tudo o que está dito abaixo sobre o caminho
            repassado vale para ela.
          </p>
          <p>
            <strong>Qual servidor de mídia.</strong> Uma chamada repassada roda
            em um dos três, e todo mundo nela passa por esse mesmo. A gente olha
            os membros do servidor que estiveram ativos nos últimos 30 dias, e o
            país guardado na conta de cada um (veja &quot;O que a gente
            coleta&quot;). Se pelo menos cinco têm país conhecido e pelo menos
            60% deles pertencem a uma região, a chamada abre lá. Se não houver
            essa maioria, ela abre na nossa região padrão. Se menos de cinco
            têm país conhecido, ela abre na região do país da primeira pessoa
            que entra. Quem administra o pqp.gg também pode fixar um canal numa
            região na mão. A região fica fixa até a sala esvaziar. As watch
            parties rodam sempre em São Paulo.
          </p>
          <p>
            <strong>
              O que o caminho repassado significa para você, sem rodeio.
            </strong>{" "}
            Para passar o seu áudio e o seu vídeo adiante, o servidor de mídia
            descriptografa o que você manda e criptografa de novo para cada
            pessoa que recebe. É isso que um servidor de mídia faz; não tem como
            repassar mídia sem mexer nela. Então, no caminho repassado, a criptografia
            é entre você e o nosso servidor, e não de ponta a ponta entre os
            participantes, e a frase que ficava aqui antes, de que o seu áudio
            não chegaria à gente nem se a gente quisesse, deixou de valer para
            toda chamada.
          </p>
          <p>
            <strong>
              O que a gente faz com uma chamada comum: repassa e joga fora.
            </strong>{" "}
            Uma chamada em DM ou em canal de voz não é gravada, não é
            armazenada, e pessoa nenhuma escuta. Nada grava essa chamada e
            nenhuma mídia dela é escrita em disco. Nenhum dos tokens que a gente
            emite para entrar numa sala carrega permissão de gravar. A mídia
            existe na memória do servidor de mídia pelo tempo de repassar o
            pacote. A gente também não consegue voltar depois e recuperar uma
            chamada dessas, porque cópia nenhuma foi feita.
          </p>
          <p>
            <strong>As watch parties são gravadas.</strong> Uma watch party é
            uma transmissão para um público, não uma chamada. Quando quem
            apresenta começa a compartilhar, o nosso servidor liga um gravador
            no servidor de mídia de São Paulo. Esse gravador produz o vídeo que
            o público assiste, e os mesmos arquivos ficam guardados depois como
            a gravação. Ela tem o que o público recebe: a tela compartilhada e o
            som dela, a câmera de quem apresenta se estiver ligada, e a voz de
            quem apresenta e dos convidados que essa pessoa coloca no ar,
            enquanto estão no ar. Quem assiste não é gravado, mas a gente anota
            quem está assistindo para contar o público, como está em &quot;O que
            a gente coleta&quot;. A gravação fica no Cloudflare R2, na
            região leste da América do Norte, e é apagada algumas horas depois do
            fim da transmissão, a não ser que seja mantida. Ela é mantida, por
            30 dias, quando alguém que pode começar watch parties ou gerenciar
            aquele canal, normalmente o dono e os admins do servidor, liga
            &quot;Manter gravação&quot; depois da transmissão, ou quando o
            servidor está configurado para guardar as gravações. Essas mesmas
            pessoas podem assistir de novo e baixar a gravação enquanto ela
            existir.
          </p>
          <p>Três ressalvas honestas:</p>
          <ul>
            <li>
              <strong>STUN e TURN.</strong> Para conectar dois dispositivos
              atrás de roteadores domésticos, os navegadores usam servidores
              STUN e, quando um caminho direto é impossível (comum em rede
              móvel), o áudio criptografado é retransmitido por um servidor{" "}
              <strong>TURN</strong>. Esses terceiros veem os endereços IP das
              pessoas na chamada, e o relay TURN carrega a mídia, mas ela
              continua criptografada entre os participantes, então o relay não
              consegue escutar. Os nossos provedores de STUN/TURN hoje são a{" "}
              <strong>Cloudflare Realtime TURN</strong>, depois Metered / Open
              Relay se a Cloudflare não estiver configurada ou não responder, depois um relay
              estático (ExpressTURN no pqp.gg) como fallback, mais os servidores
              STUN públicos do Google e da Cloudflare. No caminho repassado os mesmos relays
              podem carregar a conexão entre você e o nosso servidor de mídia.
              Nesse caso a criptografia termina no nosso servidor de mídia, como
              está descrito acima, e o relay continua sem conseguir escutar.
            </li>
            <li>
              <strong>Quem cuida das máquinas.</strong> Cada servidor de mídia é
              uma máquina virtual que a gente aluga da <strong>Vultr</strong>,
              em São Paulo, Miami e Londres, e administra por conta própria. A
              Vultr entrega o hardware, a rede e o prédio. O software que roda
              em cima é nosso.
            </li>
            <li>
              <strong>Isso é uma promessa, não uma prova.</strong> No caminho
              direto a gente não conseguiria gravar a sua chamada nem querendo,
              porque ela não chega até a gente. No caminho repassado a gente
              conseguiria, e numa chamada comum não grava. Quem tiver acesso de
              administrador àquelas máquinas pode instalar um gravador, e o que
              separa você disso é a palavra de quem opera o pqp.gg mais a
              configuração descrita acima. A gente prefere dizer isso na cara do
              que deixar a frase antiga cobrir os dois casos.
            </li>
          </ul>
          <p>
            Isso mudou em <strong>5 de setembro de 2026</strong>, quando o
            servidor de mídia entrou em produção. Antes dessa data toda chamada
            no pqp.gg era direta entre os participantes.
          </p>
        </>
      ),
    },
    {
      id: "jam",
      heading: "Jam",
      sourceRev: "8aecac1c",
      body: (
        <>
          <p>
            A Jam é onde as pessoas gravam juntas as partes de uma música: áudio, e vídeo se você ligar a câmera. As gravações, o título e o artista da música e os nomes das partes ficam nos nossos servidores e no nosso armazenamento de arquivos. Uma música num canal de Jam de um servidor é ouvida por quem vê aquele canal.
          </p>
          <h3>Publicar no jam.pqp.gg</h3>
          <p>
            Uma música também pode ficar pública em <strong>jam.pqp.gg</strong>, onde <strong>qualquer pessoa, sem conta,</strong> ouve e assiste, e os buscadores podem indexar a página. Quem começou uma música num canal pode publicar, e qualquer conta pode começar uma música pública.
          </p>
          <ul>
            <li>
              Para a parte de outra pessoa ficar pública, ela precisa autorizar: áudio e vídeo, ou só o áudio. Sem resposta, a parte não sai. Quem começou a música também decide quais partes entram, e pode deixar as de fora entrarem sozinhas.
            </li>
            <li>
              Cada pessoa aparece pelo <strong>nome de exibição, @ público se tiver um, e avatar</strong>. A página não traz id de conta nem e-mail.
            </li>
            <li>
              Uma música publicada a partir de um canal mostra o nome e o ícone do servidor, a não ser que quem começou esconda.
            </li>
            <li>
              As páginas mostram quantas vezes a música foi tocada e curtida. A contagem de toques usa um hash com chave, de mão única, da sua conta ou do seu IP, guardado por algumas horas. A curtida fica guardada com a sua conta. Para gravar, curtir ou denunciar é preciso ter conta.
            </li>
          </ul>
          <p>
            Antes de ficar pública, a capa e quadros de cada vídeo passam pelo serviço de checagem de imagem citado em &quot;Quem mais vê os seus dados&quot;. <strong>Nada checa o áudio</strong>, e títulos e nomes de parte não passam pelo filtro de texto. O que uma conta nova publica passa por uma pessoa antes de aparecer.
          </p>
          <h3>Como tirar do ar</h3>
          <p>
            Você pode mudar a sua resposta sobre as suas partes quando quiser, ou apagar a sua própria parte. Quem começou a música pode tirar qualquer parte ou despublicar a música, e nós também. As páginas públicas param de mostrar em cerca de um minuto. Um link de mídia já entregue pode continuar funcionando por até uma hora, e um arquivo apagado sai do armazenamento cerca de um dia depois.
          </p>
          <p>
            <strong>O que pode sobrar:</strong> cópias que alguém já salvou; os backups do banco de dados, por até 30 dias; um registro do que foi retirado e por quê; e uma imagem ou vídeo que a nossa checagem recusou, que guardamos como prova. Se você apagar a conta, as suas partes vão junto. Uma música que você começou num canal continua lá com as partes das outras pessoas, como de uma conta excluída.
          </p>
          <p>
            Se você entrar na lista do beta da Jam, guardamos os instrumentos que marcou, o servidor, se indicou um, e por qual link chegou. Também podemos registrar até qual passo da Jam você chegou, sem nada do conteúdo de músicas ou mensagens, por 90 dias.
          </p>
        </>
      ),
    },
    {
      id: "bots",
      heading: "Bots do servidor",
      sourceRev: "c63099c8",
      body: (
        <>
          <p>
            Quem administra um servidor pode colocar um bot nele: uma IA que responde nos canais escolhidos. Os bots ainda não estão disponíveis para todo mundo: são ligados servidor por servidor. Mensagens diretas e de grupo nunca chegam a um bot.
          </p>
          <p>
            <strong>Quando ele roda:</strong> quando alguém num desses canais menciona o bot ou responde a ele, fala o nome dele, se a staff ligou isso, ou escreve de novo logo depois de uma resposta; e quando a staff testa o bot antes de criar. Os lembretes e a mensagem de boas-vindas não chamam a IA.
          </p>
          <p>
            <strong>O que vai para a Anthropic</strong>, dona do modelo Claude que escreve as respostas: os nomes do servidor e do canal, a personalidade e as anotações que a staff escreveu para o bot, e as últimas 20 mensagens do canal com o nome e o @ de quem escreveu, <strong>inclusive de quem não chamou o bot</strong>. Isso pode incluir enquetes, até duas imagens e a transcrição de uma mensagem de voz, quando a transcrição está ligada e quem mandou deixou ligada. Quando pedem, o bot também consulta canais e membros e lê ou busca mensagens antigas em outros canais que tanto ele quanto quem pediu podem ler, e isso também é enviado.
          </p>
          <p>
            <strong>O que a gente guarda:</strong> as respostas do bot são mensagens comuns no canal. Elas são do bot, então apagar a sua conta não apaga essas respostas, mesmo que citem você. De cada chamada guardamos quem chamou, o canal, o horário e quanto foi usado, sem o texto das mensagens, além do texto de um lembrete ou de uma ação que você tenha pedido. Isso é apagado junto com o bot ou com a sua conta. Uma lista diária de quem chamou o bot, usada para contar pessoas, fica 90 dias.
          </p>
          <p>
            <strong>Como deixar as suas mensagens de fora:</strong> um bot só recebe mensagens de canais que o cargo dele enxerga. Não existe um botão por pessoa, então escreva onde o bot não enxerga, ou peça à staff para esconder um canal dele ou remover o bot. Desligar a transcrição das suas mensagens de voz deixa as palavras delas de fora.
          </p>
        </>
      ),
    },
    {
      id: "legal-bases",
      sourceRev: "50cf8be9",
      heading: "Por que a gente trata os seus dados, e a base legal",
      body: (
        <>
          <p>
            Aqui está para que a gente usa os seus dados de verdade. O art. 7 da
            LGPD diz que cada uma dessas finalidades precisa se apoiar em uma
            base legal específica, então a gente nomeou a base entre parênteses
            no fim de cada item — mas a frase simples antes dela é a parte que
            responde a pergunta que você realmente tem.
          </p>
          <ul>
            <li>
              <strong>Fazer o pqp funcionar.</strong> Criar a sua conta,
              entregar as suas mensagens, manter o seu histórico para ele estar
              lá quando você recarrega, conectar as suas chamadas de voz, gravar
              as watch parties para poderem ser assistidas de novo, lembrar das
              suas configurações e guardar as contagens da sua retrospectiva do
              ano. É o serviço básico para o qual você se cadastrou.{" "}
              <em>(Isso se apoia no nosso contrato com você: art. 7, V.)</em>
            </li>
            <li>
              <strong>
                Manter o serviço de pé e impedir que abusem dele.
              </strong>{" "}
              Limites de uso, bloqueio de ataques, investigação de problemas
              (inclusive os relatórios de erro e o analytics do site descritos
              acima), proteção de outras pessoas contra dano.{" "}
              <em>
                (Base: o nosso legítimo interesse, art. 7, IX — ponderado com os
                seus direitos e limitado ao que isso realmente exige.)
              </em>
            </li>
            <li>
              <strong>Fazer valer as nossas regras.</strong> Analisar denúncias
              e manter registros de banimento e de auditoria, para uma decisão
              de moderação poder ser conferida depois em vez de aceita na
              confiança. <em>(Base: legítimo interesse, art. 7, IX.)</em>
            </li>
            <li>
              <strong>
                Agir diante de ameaça crível à vida ou à integridade física de
                alguém
              </strong>
              , incluindo denúncia envolvendo menor de idade.{" "}
              <em>
                (Base: proteção da vida ou da incolumidade física, art. 7, VII,
                e, onde a lei nos obriga a comunicar, cumprimento de obrigação
                legal, art. 7, II.)
              </em>
            </li>
            <li>
              <strong>Cumprir a lei.</strong> Responder a uma ordem legal, ou
              guardar os registros que a lei manda guardar.{" "}
              <em>(Base: cumprimento de obrigação legal, art. 7, II.)</em>
            </li>
            <li>
              <strong>
                Nos defender, ou afirmar um direito, se um dia houver disputa.
              </strong>{" "}
              <em>
                (Base: exercício regular de direitos em processo judicial,
                administrativo ou arbitral, art. 7, VI.)
              </em>
            </li>
            <li>
              <strong>Entender como as chamadas são usadas.</strong> Contar, por
              conta e por dia, quanto tempo o seu microfone ficou aberto em
              chamadas, e quanto tempo você compartilhou a tela com ele fechado.
              Isso mostra se as pessoas conversam ou só assistem, para a gente
              saber o que melhorar nas chamadas. A gente guarda só os minutos:
              nenhum áudio, nada do que foi dito, nem quem estava com você.{" "}
              <em>
                (Base: legítimo interesse, art. 7, IX. Para se opor, desligue
                &quot;Contar meu ano&quot; em Configurações, na seção
                Privacidade, ou escreva para a gente.)
              </em>
            </li>
            <li>
              <strong>Medir a nossa publicidade.</strong> Contar quantos
              cadastros uma campanha de anúncio produziu, pela tag do Google Ads
              descrita acima. A tag informa cada visualização de página ao
              Google, e um evento de cadastro. O Google vê o seu IP e a página, como está em
              &quot;Medição de publicidade&quot;.{" "}
              <em>
                (Base: legítimo interesse, art. 7, IX. Para se opor, bloqueie a
                tag no navegador ou escreva para a gente.)
              </em>
            </li>
            <li>
              <strong>Qualquer coisa opcional que você ligar</strong>, como as
              notificações no desktop, que o seu navegador pede permissão em
              separado, ou uma conta de jogo que você escolhe ligar.{" "}
              <em>
                (Base: o seu consentimento, art. 7, I — retire quando quiser em{" "}
                <span lang="en">Settings</span> ou no navegador.)
              </em>
            </li>
          </ul>
          <p>
            Pela lei do Reino Unido, essas mesmas nove atividades se apoiam nas
            bases equivalentes do art. 6 do UK GDPR — contrato, legítimo
            interesse, obrigação legal, interesses vitais e consentimento, nessa
            ordem. O tratamento é o mesmo dos dois jeitos; só mudam os números
            dos artigos.
          </p>
          <p>
            Onde a gente se apoia em legítimo interesse, você pode se opor —
            escreva para <strong>contato@pqp.gg</strong> e a gente olha o
            tratamento específico ao qual você está se opondo.
          </p>
        </>
      ),
    },
    {
      id: "who-sees",
      sourceRev: "8669493c",
      heading: "Quem mais vê os seus dados",
      body: (
        <>
          <p>
            A gente usa serviços de terceiros para tocar o pqp.gg. Cada um
            recebe dados para a tarefa descrita ao lado, e os termos e a
            política de privacidade de cada um também valem para o que ele
            recebe:
          </p>
          <ul>
            <li>
              <strong>Clerk</strong> — autenticação. Guarda o seu e-mail e as
              suas credenciais. O seu navegador carrega as telas de login, e as
              fotos de perfil que o Clerk hospeda, direto do Clerk.
            </li>
            <li>
              <strong>Vultr</strong>: o servidor que roda a nossa aplicação e o
              banco de dados Postgres gerenciado que ela usa, os dois em{" "}
              <strong>São Paulo, Brasil</strong>. A Vultr também entrega as
              máquinas virtuais onde rodam os nossos servidores de mídia de voz,
              em <strong>São Paulo, Miami e Londres</strong>. O software em cima
              delas é nosso. A Vultr entrega as máquinas e a rede. No caminho
              repassado, o áudio e o vídeo de tela passam por um dos servidores
              de mídia para serem repassados, e as watch parties são gravadas no de
              São Paulo, como está em &quot;Chamadas de voz&quot; acima.
            </li>
            <li>
              <strong>Umami</strong> — contagem de visitas sem cookie, rodado
              pelos próprios autores como Umami Cloud. Está em &quot;Analytics do
              site&quot; acima.
            </li>
            <li>
              <strong>Cloudflare</strong> — serve o app web e o site
              institucional. O Cloudflare Web Analytics é colocado em cada
              página no edge deles em vez de ir no nosso código. As requisições
              do app ao nosso servidor, e a conexão em tempo real dele,
              mensagens incluídas, também passam pela rede da Cloudflare no
              caminho até o nosso servidor.
            </li>
            <li>
              <strong>Grafana Labs</strong>: relatórios de erro do app web, pelo
              Grafana Faro, enviados a um coletor em São Paulo. Está detalhado
              em &quot;Relatório de erros&quot; acima. O Grafana Cloud também
              recebe os logs do nosso servidor de API e guarda por 14 dias, como
              está em &quot;Técnicos&quot; acima.
            </li>
            <li>
              <strong>Cloudflare R2</strong>: armazenamento de objetos para os
              anexos de arquivo, quando os anexos estão ligados. O seu navegador
              envia e baixa os bytes dos anexos <em>direto</em> para esse
              armazenamento, usando links assinados de vida curta, então o
              provedor de armazenamento vê o seu endereço IP enquanto um arquivo
              é transferido. O R2 também guarda as gravações das watch parties e
              os backups noturnos do nosso banco de dados, na região leste da
              América do Norte.
            </li>
            <li>
              <strong>Serviços de push</strong>: só se você ligar as
              notificações push. Um aviso para iPhone passa pela Apple, um aviso
              para o app de Android passa pelo Firebase Cloud Messaging do
              Google, e um aviso para o navegador passa pelo serviço de push que
              aquele navegador usa. Os avisos para o navegador são
              criptografados, então o serviço de push não consegue ler. Os
              avisos para celular não são criptografados desse jeito, então a Apple ou o Google conseguem ler os nomes que o aviso traz. Nenhum aviso traz o texto de uma
              mensagem.
            </li>
            <li>
              <strong>Cloudflare Realtime TURN</strong>, Metered / Open Relay,
              ou ExpressTURN como fallback, mais os STUN públicos do Google e da
              Cloudflare — estabelecimento e retransmissão da conexão de voz,
              como descrito acima.
            </li>
            <li>
              <strong>Cloudflare Workers AI</strong>: transcrição das mensagens
              de voz, quando a transcrição está ligada. O áudio da mensagem vai
              para a Cloudflare, que roda o modelo de reconhecimento de fala
              (Whisper) e devolve o texto. Só acontece se quem mandou a mensagem
              deixou a transcrição ligada: ela vem ligada, e dá para desligar.
              Numa conversa, o áudio é transcrito assim que é enviado, se alguém
              na conversa quer ver o texto. Num canal de servidor, só quando
              alguém pede. O texto fica guardado junto com a mensagem e é
              apagado junto com ela. A Cloudflare roda o modelo fora do Brasil. Vídeos publicados no Baú de uma comunidade podem ganhar legendas automáticas do mesmo jeito, onde isso está ligado: o áudio do vídeo vai para a Cloudflare.
            </li>
            <li>
              <strong>OpenAI</strong>: a checagem automática de segurança de imagem. A imagem checada (uma imagem enviada, um emoji personalizado, ou a capa ou um quadro de vídeo de uma Jam pública) vai para o serviço de moderação da OpenAI.
            </li>
            <li>
              <strong>Anthropic</strong>: a IA por trás dos bots de servidor. O que ela recebe está em &quot;Bots do servidor&quot; acima. A Anthropic é uma empresa dos Estados Unidos.
            </li>
            <li>
              <strong>OpenRouter</strong>: tradução dos posts do Baú, quando a comunidade tem a tradução ligada. O título e o texto do post, e as legendas de vídeo, vão para a OpenRouter, que repassa para um modelo de linguagem, por padrão um do Google.
            </li>
          </ul>
          <p>
            Alguns terceiros são contatados diretamente pelo seu navegador:
          </p>
          <ul>
            <li>
              <strong>KLIPY, GIPHY e Tenor</strong> — a busca de GIF passa pelo
              nosso servidor e é respondida pelo KLIPY (então o provedor vê o
              termo buscado vindo da gente, não de você), mas a imagem do GIF
              em si carrega direto da CDN do provedor, então ele vê o endereço
              IP de todo mundo que vê o GIF no canal. GIFs escolhidos antes da
              troca para o KLIPY ainda carregam do GIPHY ou do Tenor.
            </li>
            <li>
              <strong>DiceBear</strong> — os avatares prontos em{" "}
              <span lang="en">Settings</span> são imagens do serviço deles. Se
              você escolhe um, o seu avatar continua sendo um link para o
              DiceBear, então todo mundo que vê o seu avatar carrega ele do
              DiceBear.
            </li>
            <li>
              <strong>Google Ads</strong> carrega a tag dele em toda página do
              pqp.gg, então o Google vê o seu endereço IP e toda página que você
              abre, pode usar essas visitas para montar públicos de remarketing
              e é avisado uma vez quando uma conta é criada.
              Está detalhado em &quot;Medição de publicidade&quot; acima.
            </li>
            <li>
              <strong>YouTube</strong>: a fila de música numa chamada de voz
              toca cada faixa no player do próprio YouTube, no seu dispositivo.
              Enquanto uma fila está tocando numa chamada em que você está, o
              seu navegador carrega o script do player do YouTube e o próprio
              player de <code>www.youtube.com</code>, e as miniaturas das
              faixas de <code>i.ytimg.com</code>, então o Google vê o seu
              endereço IP e pode definir cookies próprios. É o player padrão do
              YouTube, não o de privacidade aprimorada. Quando você adiciona um
              link ou faz uma busca na fila, o nosso servidor envia esse link
              ou termo de busca ao YouTube, e ao Spotify se for um link do
              Spotify, então eles veem isso vindo da gente, não de você.
            </li>
            <li>
              <strong>Embeds de YouTube, Twitch, TikTok e Instagram no Baú</strong>:
              o Baú é o feed de posts de uma comunidade, e um post pode trazer
              um vídeo de um desses. O seu navegador carrega o player direto do
              provedor à medida que o post entra na tela: o YouTube por{" "}
              <code>www.youtube-nocookie.com</code>, o endereço de privacidade
              aprimorada do YouTube, a Twitch de{" "}
              <code>player.twitch.tv</code> ou <code>clips.twitch.tv</code>, o
              TikTok de <code>www.tiktok.com</code> e o Instagram de{" "}
              <code>www.instagram.com</code>. O provedor vê o seu endereço IP e
              trata isso sob os termos dele. Um post trancado mostra só uma
              miniatura do YouTube, carregada de <code>i.ytimg.com</code>.
            </li>
            <li>
              <strong>Steam, Battle.net e Twitch</strong> — só se você clicar
              em Conectar. O navegador vai até o provedor e volta com a prova
              de quem você é. A gente não guarda os tokens de acesso deles.
            </li>
            <li>
              <strong>GitHub Sponsors</strong> e o seu banco, se você doar —
              esses pagamentos acontecem nos sites deles, não no pqp. A gente
              não recebe uma lista de quem deu.
            </li>
            <li>
              <strong>O contador de download do Android</strong> no pqp.gg
              manda um beacon de um byte para o painel do operador quando você
              toca no botão do APK. Não leva conta. O painel limita por IP
              durante um minuto.
            </li>
          </ul>
          <p>
            A gente deliberadamente <em>não</em> usa hot-link nas imagens de
            prévia de link: elas passam pelo nosso servidor, então abrir um
            canal nunca conta ao site linkado quem é você.
          </p>
          <p>
            A gente também divulga dados quando uma ordem legal válida exige, ou
            quando é necessário para proteger alguém de dano grave. A gente não
            vende dados pessoais.
          </p>
        </>
      ),
    },
    {
      id: "where-processed",
      sourceRev: "575ce387",
      heading: "Onde os seus dados são tratados",
      body: (
        <>
          <p>
            <strong>
              Os seus dados são tratados em vários países, e provavelmente não
              no seu.
            </strong>{" "}
            Clerk, Cloudflare, o nosso armazenamento de objetos, os provedores
            de STUN/TURN, o Google (Fonts, a tag do Google Ads e o YouTube), o
            Umami e os outros provedores de embed operam globalmente e
            normalmente tratam dados nos Estados Unidos e na Europa. O servidor de aplicação
            e o banco de dados rodam na <strong>Vultr</strong> em{" "}
            <strong>São Paulo, Brasil</strong>. Os relatórios de erro do app web
            vão para um coletor da Grafana em São Paulo. A pessoa que administra
            o pqp.gg está no Reino Unido, então tudo que é tratado por um humano
            é tratado lá.
          </p>
          <p>Parte dos seus dados sai do Brasil no dia a dia:</p>
          <ul>
            <li>
              Uma chamada de voz repassada pode rodar no nosso servidor de mídia
              em Miami ou em Londres em vez de São Paulo, dependendo de onde
              estão os membros do servidor. Veja &quot;Chamadas de voz&quot;.
            </li>
            <li>
              As gravações das watch parties, e os backups noturnos do nosso
              banco de dados inteiro (mensagens incluídas), ficam no Cloudflare
              R2, na região leste da América do Norte.
            </li>
            <li>
              Quando a transcrição de mensagens de voz está ligada, o áudio da
              mensagem sai do Brasil: vai para a Cloudflare Workers AI, que roda
              o modelo fora do país, normalmente nos Estados Unidos ou na
              Europa. Isso é uma transferência internacional de dados pessoais
              (LGPD, art. 33), e se apoia na mesma base das outras, logo abaixo.
            </li>
            <li>
              Imagens em checagem, o que um bot de servidor lê, o áudio de vídeo do Baú sendo legendado e o texto do Baú sendo traduzido também vão para os serviços citados acima, fora do Brasil.
            </li>
          </ul>
          <p>
            A base honesta dessas transferências: são serviços comerciais
            comuns, usados nos termos publicados por cada um deles, e é nesses
            termos que as transferências se apoiam. Não existe acordo de
            transferência sob medida negociado para o pqp, porque não existe
            empresa para assinar e não existe advogado para redigir. Quem lê uma
            denúncia ou responde a um pedido de exclusão está no Reino Unido, e
            isso também é uma transferência.
          </p>
        </>
      ),
    },
    {
      id: "retention",
      sourceRev: "8d3288e7",
      heading: "Por quanto tempo a gente guarda cada coisa",
      body: (
        <>
          <ul>
            <li>
              <strong>Conta e perfil</strong> — até a conta ser excluída.
            </li>
            <li>
              <strong>A declaração de 18+</strong> — a resposta sim-ou-não e
              quando você respondeu, até a conta ser excluída. A data de
              nascimento em si só é guardada quando a resposta foi de menor de
              18 anos.
            </li>
            <li>
              <strong>Mensagens em um servidor</strong> — por tempo
              indeterminado, por padrão. Cada dono de servidor pode definir uma{" "}
              <strong>janela de retenção de mensagens</strong> para o servidor
              dele, depois da qual uma rotina diária apaga as mensagens mais
              antigas que essa janela. Mensagens fixadas ficam de fora. O padrão
              é não ter janela, então nada é apagado a menos que o dono peça.
            </li>
            <li>
              <strong>Mensagens diretas e grupos de DM</strong> — guardados por
              tempo indeterminado.{" "}
              <strong>
                As janelas de retenção de servidor não valem para DMs.
              </strong>{" "}
              Tirar uma DM da sua barra lateral esconde ela da sua visão; não
              apaga a conversa para a outra pessoa. Apagar mensagens específicas
              que você enviou apaga elas de verdade.
            </li>
            <li>
              <strong>Anexos</strong> — o mesmo tempo que a mensagem à qual
              pertencem. Quando a mensagem some, uma rotina de hora em hora
              apaga o arquivo guardado.
            </li>
            <li>
              <strong>Logs de auditoria de servidor</strong> — 90 dias, depois
              apagados automaticamente.
            </li>
            <li>
              <strong>Cache de prévia de link</strong> — atualizado depois de 7
              dias; as entradas hoje não são expurgadas. Elas contêm metadados
              da página, não dados pessoais sobre você.
            </li>
            <li>
              <strong>Amostras de status do serviço</strong> — 30 dias. Não
              contêm informação de usuário nem de servidor.
            </li>
            <li>
              <strong>Banimentos</strong> — guardados até o dono do servidor
              desfazer, para o banimento sobreviver à saída da pessoa banida.
            </li>
            <li>
              <strong>Gravações de watch party</strong>: algumas horas depois do
              fim da transmissão, e depois apagadas. Uma gravação mantida,
              porque a equipe do servidor ligou &quot;Manter gravação&quot; ou o
              servidor está configurado para guardar, fica 30 dias.
            </li>
            <li>
              <strong>Dias de atividade e primeiros passos</strong>: até a sua
              conta ser excluída.
            </li>
            <li>
              <strong>Contagens da retrospectiva e watch parties assistidas</strong>:
              até a sua conta ser excluída. A retrospectiva pronta: até lá, ou até
              você desligar.
            </li>
            <li>
              <strong>Cards de alerta do AutoMod</strong>: o mesmo tempo que
              qualquer outra mensagem daquele canal. A janela de retenção de
              mensagens do servidor, se ele tiver uma, apaga esses cards como
              qualquer outra mensagem.
            </li>
            <li>
              <strong>O seu país</strong>: atualizado enquanto você usa o app, e
              apagado junto com a sua conta. Só contam os membros vistos nos
              últimos 30 dias quando uma chamada escolhe a região.
            </li>
            <li>
              <strong>Logs do servidor</strong>: 14 dias no Grafana Cloud. A
              cópia do próprio servidor de API é limitada por tamanho, até 100 MB
              por serviço, o que no nosso volume cobre vários meses.
            </li>
            <li>
              <strong>Backups do banco de dados</strong>: toda noite a gente
              copia o banco de dados inteiro para o Cloudflare R2, na região
              leste da América do Norte, e guarda cada cópia por 30 dias. O
              servidor que faz a cópia também guarda as cópias dos últimos 7
              dias. A Vultr, que roda o banco de dados, também guarda os backups
              dela, por no máximo 14 dias.
            </li>
          </ul>
          <p>
            <strong>O que sobrevive à exclusão da sua conta.</strong> Excluir a
            sua conta remove o seu perfil, as suas configurações e todas as
            mensagens que você escreveu, em qualquer lugar. Alguns registros
            ficam, cada um porque a lei permite manter dados quando eles são
            necessários para cumprir obrigação legal ou para exercer direitos em
            processo (art. 16 da LGPD; o UK GDPR tem a mesma ressalva no art.
            17(3)):
          </p>
          <ul>
            <li>
              <strong>
                Entradas de auditoria das ações de moderação que você tomou
              </strong>{" "}
              no servidor de outra pessoa. A entrada fica e o seu id de usuário
              é removido dela, e o log continua sendo apagado depois de 90 dias
              como qualquer outra entrada. É o único registro de que um
              moderador apagou uma mensagem ou baniu um membro; se excluir a
              conta apagasse isso, abusar de um servidor estaria a um clique de
              ser apagado também.
            </li>
            <li>
              <strong>Banimentos e silenciamentos que você aplicou em outras
              pessoas</strong>,
              com o seu id removido. Esse registro é um fato sobre quem foi
              banido e sobre o servidor, não sobre você — removê-lo readmitiria
              em silêncio todo mundo que você já baniu.
            </li>
            <li>
              <strong>Denúncias que outras pessoas fizeram sobre você</strong>,
              incluindo a cópia do conteúdo denunciado guardada como prova, com
              o seu id removido. Uma denúncia tem que sobreviver ao que ela
              aponta, senão excluir a conta seria um jeito de destruir o
              registro da sua própria conduta. Denúncias já resolvidas são
              apagadas depois de 90 dias.
            </li>
            <li>
              <strong>Denúncias que você fez sobre outras pessoas</strong>, com
              o seu id removido. São registros da conduta de outra pessoa, e uma
              fila aberta não pode se esvaziar porque quem denunciou foi embora.
            </li>
          </ul>
          <p>
            Mais algumas coisas continuam depois da exclusão, não por motivo
            legal:
          </p>
          <ul>
            <li>
              <strong>Gravações de watch party em que você aparece</strong>,
              como quem apresenta ou como convidado no ar. Elas pertencem ao
              canal do servidor e são apagadas quando os 30 dias acabam.
            </li>
            <li>
              <strong>O registro das watch parties que você apresentou</strong>:
              o canal, quando começou e terminou e, em algumas transmissões, o
              id da sua conta. Ele continua depois que os arquivos são
              apagados, e excluir a conta ainda não apaga esse registro. Ele
              não tem vínculo com a sua conta no banco de dados, então nada o
              remove sozinho. Você pode escrever para a gente pedindo para
              apagar.
            </li>
            <li>
              <strong>Cards de alerta do AutoMod sobre você.</strong> O autor do
              card que o AutoMod posta quando bloqueia a sua mensagem é o
              AutoMod, não você, então ele não está entre as mensagens que
              excluir a conta remove. Ele guarda o seu nome, a sua tag e o texto
              que o AutoMod bloqueou, até a janela de retenção do servidor
              apagá-lo, se o servidor tiver uma. A equipe do servidor pode
              apagá-lo antes, e você pode escrever para a gente pedindo para
              remover.
            </li>
            <li>
              <strong>O que um bot de servidor respondeu a você.</strong> As respostas são mensagens do bot, então ficam, e a lista diária de quem chamou um bot é guardada por até 90 dias.
            </li>
            <li>
              <strong>Feedback que você mandou e chamadas que você
              avaliou</strong>, com o seu id removido. O texto, os comentários e
              os dados do dispositivo continuam, para um relato de bug ainda
              poder ser resolvido.
            </li>
            <li>
              <strong>Backups do banco de dados.</strong> Um backup feito antes
              de você excluir a conta ainda tem os seus dados, até esse backup
              ser apagado 30 dias depois de feito. A gente usa backup só para
              recuperar o serviço depois de uma falha, nunca para trazer de volta
              uma conta.
            </li>
          </ul>
          <p>
            Fora esses, a gente pode guardar o mínimo necessário para cumprir
            obrigação legal ou para exercer direitos em processo.
          </p>
        </>
      ),
    },
    {
      id: "rights",
      sourceRev: "30750a40",
      heading: "Os seus direitos, e como usar",
      body: (
        <>
          <p>
            O art. 18 da LGPD te dá os direitos abaixo, e os arts. 15–21 do UK
            GDPR te dão os mesmos com outros nomes. Os dois mais pesados —{" "}
            <strong>conseguir uma cópia dos seus dados e excluir a sua conta</strong>{" "}
            — são self-service no app, em <span lang="en">Settings</span>, na
            seção <span lang="en">&quot;Your data&quot;</span>. Outros são
            self-service em outros pontos das configurações, e o resto é tratado
            por uma pessoa. Onde um controle não existe, a gente diz isso em vez
            de descrever um botão que não foi construído.
          </p>
          <ul>
            <li>
              <strong>
                Confirmação de que a gente trata os seus dados, e acesso a eles
                (art. 18, I e II)
              </strong>{" "}
              — self-service: <strong lang="en">Download my data</strong>, em{" "}
              <span lang="en">Settings</span>, na seção{" "}
              <span lang="en">&quot;Your data&quot;</span>, monta um arquivo com
              os dados de conta, as configurações e as mensagens que a gente tem
              sobre você, incluindo a sua declaração de 18+. Para o que esse
              arquivo não cobrir, escreva para <strong>contato@pqp.gg</strong>.
            </li>
            <li>
              <strong>
                Correção de dados incompletos ou desatualizados (art. 18, III)
              </strong>{" "}
              — self-service: mude o seu nome de exibição, a sua tag, o handle
              público, o avatar, o banner e as configurações em{" "}
              <span lang="en">Settings</span>, dentro do app. Para o que você
              não conseguir mudar lá, escreva para a gente.
            </li>
            <li>
              <strong>
                Anonimização, bloqueio ou eliminação de dados desnecessários ou
                excessivos (art. 18, IV)
              </strong>{" "}
              — escreva para a gente descrevendo o que quer remover. Você também
              pode apagar as suas próprias mensagens uma a uma no app, ou
              excluir a conta inteira você mesmo — veja o art. 18, VI abaixo.
            </li>
            <li>
              <strong>Portabilidade (art. 18, V)</strong> — self-service:{" "}
              <strong lang="en">Download my data</strong> te dá um arquivo JSON
              estruturado e legível por máquina. Ele traz o seu perfil, as suas
              configurações, a sua declaração de 18+, os servidores em que você
              está e o seu cargo em cada um, todas as mensagens que você
              escreveu com o canal e o servidor em que estavam e os arquivos
              anexados a elas, contas de jogo ligadas, as conversas de que você
              participou, quem você bloqueou, as denúncias que você fez, as ações de moderação que você tomou, os seus dias de
              atividade, e as contagens da retrospectiva, os anos guardados e as
              watch parties que você assistiu. Ainda não inclui o seu{" "}
              <code>@handle</code> público, o banner, os depoimentos, os
              parâmetros de campanha do seu cadastro, o país guardado, os momentos dos primeiros passos, os seus registros de push, as suas respostas à lista de espera da watch
              party, as gravações de watch party, as suas reações, a sua lista de
              amigos, o feedback que você mandou, as avaliações de chamada, as suas músicas e gravações da Jam nem os lembretes que você pediu a um bot. Para esses, escreva para a
              gente. Contas muito grandes têm um limite, e
              o arquivo avisa quando foi cortado. (<em>Donos</em> de servidor também podem
              exportar um servidor inteiro em{" "}
              <span lang="en">Server Settings</span>, mas essa é uma ferramenta
              de dono que cobre as mensagens de todo mundo naquele servidor —
              não é uma exportação de dados pessoais.)
            </li>
            <li>
              <strong>
                Eliminação dos dados tratados com consentimento (art. 18, VI)
              </strong>{" "}
              — self-service: <strong lang="en">Delete my account</strong>, em{" "}
              <span lang="en">Settings</span>, na seção{" "}
              <span lang="en">&quot;Your data&quot;</span>. Você confirma
              digitando a sua própria tag. É permanente, não tem como desfazer,
              e a gente não restaura conta excluída a partir dos nossos backups.
              É exclusão de verdade em vez de conta escondida: o seu perfil, as
              configurações, todas as
              mensagens que você escreveu em qualquer lugar, as suas reações,
              menções, marcadores de leitura, participações em servidores e em
              conversas, os convites que você criou e os arquivos que você
              enviou vão todos embora, e a sua conta no Clerk é excluída
              também. Alguns registros de moderação ficam para trás — veja
              &quot;O que sobrevive à exclusão da sua conta&quot; acima.{" "}
              <strong>Uma coisa impede:</strong> se você ainda é dono de um
              servidor com outras pessoas dentro, a gente recusa e diz quais são
              esses servidores, porque levar o servidor junto destruiria as
              mensagens de todo mundo lá dentro para atender o seu pedido.
              Transfira o servidor para outro membro, ou apague o servidor, e
              depois exclua a sua conta. Servidor onde não tem mais ninguém não
              é problema — ele vai junto com a conta. Para o que isso não
              cobrir, escreva para <strong>contato@pqp.gg</strong>.
            </li>
            <li>
              <strong>
                Informação sobre com quem a gente compartilha dados (art. 18,
                VII)
              </strong>{" "}
              — a lista está em &quot;Quem mais vê os seus dados&quot; acima;
              escreva para a gente se quiser mais detalhe.
            </li>
            <li>
              <strong>
                Informação sobre a possibilidade de não consentir e as
                consequências (art. 18, VIII)
              </strong>{" "}
              — os únicos recursos baseados em consentimento são opcionais, como
              as notificações no desktop. Não consentir desliga aquele recurso e
              nada mais.
            </li>
            <li>
              <strong>Revogação do consentimento (art. 18, IX)</strong> —
              desligue o recurso em <span lang="en">Settings</span> ou revogue a
              permissão no navegador.
            </li>
          </ul>
          <p>
            <strong>O que a sua exportação deixa de fora, e por quê.</strong>{" "}
            Ela contém as mensagens que <em>você</em> escreveu. Não contém
            mensagens que outras pessoas escreveram, incluindo a outra metade
            das suas mensagens diretas. Aquelas palavras são dado pessoal delas,
            não seu — o direito de acesso é o direito de acesso a dados sobre{" "}
            <em>você</em>, e uma mensagem que outra pessoa escreveu é a
            expressão dessa pessoa. Deixar isso de fora te custa muito pouco:
            você continua podendo ler cada uma dessas mensagens no app,
            exatamente como sempre pôde. O que muda é só se as palavras de outra
            pessoa viram um arquivo que pode ser encaminhado, publicado ou
            entregue a um terceiro em uma ação só. Pelo mesmo motivo, uma
            denúncia que você fez lista o que você disse e quem você denunciou,
            mas não a cópia do conteúdo denunciado. No lugar da transcrição, o
            arquivo lista cada conversa de que você participou, quem mais estava
            nela, quando ela teve movimento pela última vez e quantas das
            mensagens eram suas. Se você precisar mesmo do outro lado — um
            processo judicial, uma denúncia de assédio — escreva para{" "}
            <strong>contato@pqp.gg</strong>, e esse pedido é avaliado a mão. Não
            existe caminho self-service para as mensagens de outra pessoa, e não
            deveria existir.
          </p>
          <p>
            <strong>Como fazer um pedido.</strong> Escreva para{" "}
            <strong>contato@pqp.gg</strong> do e-mail da sua conta, dizendo o
            que você quer. A gente pode pedir informação para confirmar que é
            você mesmo — e não vai pedir mais do que o necessário. O art. 19 da
            LGPD nos dá até <strong>15 dias</strong> para uma resposta completa
            e a lei do Reino Unido permite um mês; a gente trabalha com o prazo
            mais curto. Esses são prazos legais, não um nível de serviço que a
            gente inventou, e são os únicos prazos deste site que não somos nós
            que definimos.
          </p>
          <p>
            <strong>O que a gente ainda não consegue fazer.</strong> Excluir a
            sua conta <em>de fato</em> tira as mensagens que você escreveu das
            conversas de outras pessoas, incluindo as mensagens diretas delas
            com você. O custo honesto é que o lado delas dessas conversas fica
            com buracos onde estava a sua metade, e não tem como dar exclusão a
            alguém sem isso. O que a gente não alcança é a cópia que já saiu dos
            nossos sistemas: as suas mensagens ainda vão estar em uma exportação
            que um dono de servidor rodou antes de você sair, e em qualquer
            print que outro membro tirou. Uma gravação de watch party que alguém
            baixou guarda a sua voz e a sua imagem se você esteve no ar. Dentro
            dos nossos sistemas, um backup do banco de dados feito antes de você
            sair guarda os seus dados até expirar, depois de 30 dias.
          </p>
          <p>
            Você também tem o direito de reclamar a uma autoridade se achar que
            a gente tratou os seus dados de forma errada: no Brasil, a{" "}
            <strong>ANPD (Autoridade Nacional de Proteção de Dados)</strong>; no
            Reino Unido, o{" "}
            <strong>Information Commissioner&apos;s Office (ICO)</strong>.
          </p>
        </>
      ),
    },
    {
      id: "controls",
      sourceRev: "4cdbb093",
      heading: "Controles que você tem no app hoje",
      body: (
        <ul>
          <li>
            <strong>Bloqueio.</strong> Bloquear alguém impede que qualquer um
            dos dois abra ou mande mensagem direta para o outro, e faz as
            mensagens da pessoa pararem de te notificar. Saiba do limite:{" "}
            <strong>bloquear não é ficar invisível</strong> — em um servidor
            onde vocês dois estão, a pessoa continua vendo as mensagens que você
            publica lá, e você continua vendo que ela publicou, recolhido.
          </li>
          <li>
            <strong>Privacidade de DM.</strong> Escolha quem pode começar uma DM
            com você: todo mundo, só quem compartilha um servidor com você (o
            padrão), ou ninguém. Isso vale para conversas novas; não fecha as
            que já existem.
          </li>
          <li>
            <strong>Apagar as suas próprias mensagens</strong> e sair de
            qualquer servidor.
          </li>
          <li>
            <strong>Baixar os seus dados e excluir a sua conta</strong> — em{" "}
            <span lang="en">Settings</span>, na seção{" "}
            <span lang="en">&quot;Your data&quot;</span>. Os dois estão
            descritos acima.
          </li>
          <li>
            <strong>Handle público e contas de jogo.</strong> Reivindicar um
            handle é opcional. A visibilidade da conexão é escondida,
            compartilhada ou pública. Desligar uma conta de jogo apaga aquela
            linha.
          </li>
        </ul>
      ),
    },
    {
      id: "security",
      sourceRev: "f0285dd6",
      heading: "Segurança",
      body: (
        <p>
          O tráfego é criptografado em trânsito. A voz é criptografada em
          trânsito nos dois caminhos: de ponta a ponta entre os participantes no
          caminho direto, e entre você e o nosso servidor de mídia no
          repassado, onde ele precisa mexer na mídia para repassá-la. Os links de anexo são
          de vida curta e assinados, em vez de públicos. O nosso servidor se
          recusa a buscar prévia de link em endereços de rede interna. Nenhum
          sistema é perfeitamente seguro, e este é mantido por uma pessoa sem
          equipe de segurança atrás. Se você encontrar uma vulnerabilidade, por
          favor conte para a gente em <strong>contato@pqp.gg</strong> antes de
          contar para qualquer outra pessoa. Se um incidente de segurança criar
          risco real para você, a gente comunica você e a autoridade competente,
          como exigem o art. 48 da LGPD e os arts. 33–34 do UK GDPR.
        </p>
      ),
    },
    {
      id: "self-hosted",
      sourceRev: "c521ca41",
      heading: "Instâncias self-hosted",
      body: (
        <p>
          Se você roda o pqp por conta própria, você escolhe o banco de dados, a
          aplicação do Clerk e a hospedagem, e você é o controlador dos seus
          usuários. O pqp.gg não recebe os dados dos seus usuários. A nossa
          publicidade, o nosso analytics e o nosso relatório de erros também
          não chegam na sua cópia: a tag do Google Ads e o Umami
          descritos acima são adicionados só na compilação do pqp.gg, e o
          Grafana Faro só liga quando a compilação recebe o endereço do nosso
          coletor, então uma instância self-hosted não manda nada para eles. Conte para os seus membros como
          você lida com as informações deles.
        </p>
      ),
    },
    {
      id: "changes",
      sourceRev: "d2252693",
      heading: "Mudanças",
      body: (
        <p>
          A gente pode atualizar esta política. A data de atualização no topo
          vai mudar, e a gente avisa no app antes de mudanças que afetem você de
          forma relevante passarem a valer.
        </p>
      ),
    },
    {
      id: "contact",
      sourceRev: "7751323d",
      heading: "Contato",
      body: (
        <p>
          Pedidos de privacidade, abuso e segurança, relatos de vulnerabilidade
          e qualquer outra coisa desta página: <strong>contato@pqp.gg</strong>.
          Um endereço, lido pela única pessoa que toca o pqp.gg.
        </p>
      ),
    },
  ],
};
